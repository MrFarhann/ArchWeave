import type { DetectedPackage, ProjectAnalysis } from '../analysis-types.js';
import {
  classifyWorkspaceArchitecture,
  getGlobMatcher,
  ownerPackageForFile,
} from '../architecture/classify.js';
import {
  PRESET_DEFINITIONS,
  resolveArchitectureModel,
} from '../architecture/presets.js';
import type {
  ArchitectureConfig,
  ClassificationContext,
  EffectiveArchitectureModel,
} from '../architecture/types.js';
import {
  computeConfigDigest,
  parseRuleConfigEntry,
  type PackagePolicyConfig,
  type ProjectConfig,
} from '../config/index.js';
import type { GraphSnapshot } from '../graph/index.js';
import type { AnalysisProgressCallback } from '../contracts/index.js';
import type { TimingCollector } from '../performance.js';
import { emitProgress, progressStep } from '../progress.js';
import type { Workspace } from '../workspace/index.js';
import {
  computeViolationFingerprint,
  computeViolationIdentityParts,
} from './fingerprint.js';
import { createDefaultRuleRegistry, type RuleRegistry } from './registry.js';
import type {
  ArchitectureCheckResult,
  ArchitectureCheckSummary,
  RuleConfigEntry,
  RuleDraftViolation,
  RuleSeverity,
  RuleViolation,
} from './types.js';

export type { ArchitectureCheckResult, ArchitectureCheckSummary };

export interface EffectiveRuleSetting {
  severity: RuleSeverity;
  options: unknown;
  optionsKey: string;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort((a, b) => a.localeCompare(b, 'en'))
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function mergeArchitectureConfigs(
  base: ArchitectureConfig | undefined,
  override: ArchitectureConfig | undefined,
): ArchitectureConfig | undefined {
  if (!base && !override) return undefined;
  if (!override) return base;
  if (!base) return override;
  return {
    ...((override.preset ?? base.preset)
      ? { preset: override.preset ?? base.preset }
      : {}),
    ...(base.modules || override.modules
      ? { modules: { ...(base.modules ?? {}), ...(override.modules ?? {}) } }
      : {}),
    ...((override.layers ?? base.layers)
      ? { layers: override.layers ?? base.layers }
      : {}),
    ...((override.features ?? base.features)
      ? { features: override.features ?? base.features }
      : {}),
    ...((override.domains ?? base.domains)
      ? { domains: override.domains ?? base.domains }
      : {}),
    ...((override.publicApi ?? base.publicApi)
      ? { publicApi: override.publicApi ?? base.publicApi }
      : {}),
    ...(base.internal || override.internal
      ? {
          internal: [...(base.internal ?? []), ...(override.internal ?? [])],
        }
      : {}),
    ...(base.boundaries || override.boundaries
      ? {
          boundaries: [
            ...(base.boundaries ?? []),
            ...(override.boundaries ?? []),
          ],
        }
      : {}),
    ...(base.naming || override.naming
      ? {
          naming: {
            files: [
              ...(base.naming?.files ?? []),
              ...(override.naming?.files ?? []),
            ],
            directories: [
              ...(base.naming?.directories ?? []),
              ...(override.naming?.directories ?? []),
            ],
          },
        }
      : {}),
  };
}

function matchPackagePolicies(
  pkg: DetectedPackage,
  packagesConfig: Readonly<Record<string, PackagePolicyConfig>> | undefined,
): PackagePolicyConfig[] {
  if (!packagesConfig) return [];
  const matches: Array<{ score: number; policy: PackagePolicyConfig }> = [];
  for (const [selector, policy] of Object.entries(packagesConfig)) {
    if (selector === pkg.path || (pkg.name && selector === pkg.name)) {
      matches.push({ score: 10_000 + selector.length, policy });
      continue;
    }
    const matcher = getGlobMatcher(selector);
    if (matcher(pkg.path) || (pkg.name && matcher(pkg.name))) {
      const wildcard = selector.search(/[*?[{!]/);
      const prefixLen = wildcard === -1 ? selector.length : wildcard;
      matches.push({ score: prefixLen, policy });
    }
  }
  return matches.sort((a, b) => a.score - b.score).map((entry) => entry.policy);
}

function buildRuleSettings(
  architecture: ArchitectureConfig | undefined,
  rules: Readonly<Record<string, RuleConfigEntry>> | undefined,
  registry: RuleRegistry,
): Map<string, EffectiveRuleSetting> {
  const settings = new Map<string, EffectiveRuleSetting>();
  const applyEntry = (ruleId: string, entry: RuleConfigEntry) => {
    const rule = registry.get(ruleId);
    if (!rule) {
      throw new Error(`Unknown rule "${ruleId}" in configuration`);
    }
    const parsed = parseRuleConfigEntry(ruleId, entry);
    const validatedOptions = rule.validateOptions(parsed.options);
    settings.set(ruleId, {
      severity: parsed.severity,
      options: validatedOptions,
      optionsKey: stableStringify(validatedOptions),
    });
  };

  if (architecture?.preset) {
    const preset = PRESET_DEFINITIONS[architecture.preset];
    for (const [ruleId, severity] of Object.entries(preset.recommendedRules)) {
      applyEntry(ruleId, severity);
    }
  }
  if (
    architecture?.boundaries?.length &&
    !settings.has('no-forbidden-imports') &&
    !rules?.['no-forbidden-imports']
  ) {
    applyEntry('no-forbidden-imports', 'error');
  }
  if (rules) {
    for (const [ruleId, entry] of Object.entries(rules)) {
      applyEntry(ruleId, entry);
    }
  }
  return settings;
}

function applyRuleMap(
  target: Map<string, EffectiveRuleSetting>,
  rules: Readonly<Record<string, RuleConfigEntry>> | undefined,
  registry: RuleRegistry,
): void {
  if (!rules) return;
  for (const [ruleId, entry] of Object.entries(rules)) {
    const rule = registry.get(ruleId);
    if (!rule) {
      throw new Error(`Unknown rule "${ruleId}" in configuration`);
    }
    const parsed = parseRuleConfigEntry(ruleId, entry);
    const validatedOptions = rule.validateOptions(parsed.options);
    target.set(ruleId, {
      severity: parsed.severity,
      options: validatedOptions,
      optionsKey: stableStringify(validatedOptions),
    });
  }
}

function asPatternArray(value: string | readonly string[]): string[] {
  return typeof value === 'string' ? [value] : [...value];
}

export interface EvaluateArchitectureInput {
  analysis: ProjectAnalysis;
  graph: GraphSnapshot;
  workspace: Workspace;
  config?: ProjectConfig;
  registry?: RuleRegistry;
  timings?: TimingCollector;
  onProgress?: AnalysisProgressCallback;
}

export interface EffectivePolicy {
  readonly workspaceModel: EffectiveArchitectureModel;
  readonly classification: ClassificationContext;
  readonly effectiveByFile: ReadonlyMap<
    string,
    ReadonlyMap<string, EffectiveRuleSetting>
  >;
}

/** Shared policy resolution with workspace, package, and path override precedence. */
export function prepareEffectivePolicy(
  input: Omit<EvaluateArchitectureInput, 'graph'>,
): EffectivePolicy {
  const { analysis, workspace } = input;
  const config = input.config ?? { schemaVersion: 1 };
  const registry = input.registry ?? createDefaultRuleRegistry();

  const workspaceModel = resolveArchitectureModel(config.architecture);
  const workspaceRuleSettings = buildRuleSettings(
    config.architecture,
    config.rules,
    registry,
  );

  const packageModels = new Map<string, EffectiveArchitectureModel>();
  const packageRules = new Map<string, Map<string, EffectiveRuleSetting>>();

  for (const pkg of analysis.workspace.packages) {
    const matched = matchPackagePolicies(pkg, config.packages);
    if (matched.length === 0) continue;
    let mergedArch = config.architecture;
    for (const policy of matched) {
      if (policy.architecture) {
        mergedArch = mergeArchitectureConfigs(mergedArch, policy.architecture);
      }
    }
    // Derive preset and implicit boundary rules from the effective package model,
    // then layer explicit workspace and package rule settings on top.
    const pkgRuleSettings = buildRuleSettings(
      mergedArch,
      config.rules,
      registry,
    );
    for (const policy of matched) {
      applyRuleMap(pkgRuleSettings, policy.rules, registry);
    }
    packageModels.set(pkg.path, resolveArchitectureModel(mergedArch));
    packageRules.set(pkg.path, pkgRuleSettings);
  }

  const classify = () =>
    classifyWorkspaceArchitecture(
      analysis,
      workspaceModel,
      packageModels,
      workspace,
    );
  const classification = input.timings
    ? input.timings.measure('architectureClassification', classify)
    : classify();

  // Resolve effective rule settings per file (workspace -> package -> overrides)
  const effectiveByFile = new Map<string, Map<string, EffectiveRuleSetting>>();
  const ensureFileMap = (file: string) => {
    let map = effectiveByFile.get(file);
    if (!map) {
      const pkg = ownerPackageForFile(file, analysis.workspace.packages);
      const base =
        (pkg ? packageRules.get(pkg.path) : undefined) ?? workspaceRuleSettings;
      map = new Map(base);
      const cls = classification.classifications.get(file);
      const pkgRel = cls?.packageRelativeFile ?? file;
      for (const override of config.overrides ?? []) {
        const filesMatchers = asPatternArray(override.files).map(
          getGlobMatcher,
        );
        const matchesInclude = filesMatchers.some(
          (fn) => fn(file) || fn(pkgRel),
        );
        if (!matchesInclude) continue;
        const excludeMatchers = override.exclude
          ? asPatternArray(override.exclude).map(getGlobMatcher)
          : [];
        const matchesExclude = excludeMatchers.some(
          (fn) => fn(file) || fn(pkgRel),
        );
        if (matchesExclude) continue;
        applyRuleMap(map, override.rules, registry);
      }
      effectiveByFile.set(file, map);
    }
    return map;
  };

  for (const file of analysis.files) ensureFileMap(file);

  // Also ensure package manifest virtual files inherit package-level rules
  const allTargetFiles = new Set<string>(analysis.files);
  for (const pkg of analysis.workspace.packages) {
    const manifestFile =
      pkg.path === '.' ? 'package.json' : `${pkg.path}/package.json`;
    allTargetFiles.add(manifestFile);
    if (!effectiveByFile.has(manifestFile)) {
      effectiveByFile.set(
        manifestFile,
        new Map(packageRules.get(pkg.path) ?? workspaceRuleSettings),
      );
    }
  }

  return { workspaceModel, classification, effectiveByFile };
}

/** Evaluate explicit policies; never enforce inferred conventions implicitly. */
export function evaluateArchitecture(
  input: EvaluateArchitectureInput,
): ArchitectureCheckResult {
  const { analysis, graph, workspace, onProgress } = input;
  const config = input.config ?? { schemaVersion: 1 };
  const registry = input.registry ?? createDefaultRuleRegistry();
  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'architecture-classification',
    message: 'Classifying workspace architecture',
  });
  const { workspaceModel, classification, effectiveByFile } =
    prepareEffectivePolicy({
      analysis,
      workspace,
      config,
      registry,
      ...(input.timings ? { timings: input.timings } : {}),
    });
  emitProgress(onProgress, {
    type: 'stage-complete',
    stage: 'architecture-classification',
    message: `Classified ${analysis.files.length} source file(s)`,
  });
  const allTargetFiles = new Set(effectiveByFile.keys());

  // Group active files by (ruleId, optionsKey) so rules evaluate cleanly with exact per-file overrides
  const groups = new Map<
    string,
    {
      ruleId: string;
      options: unknown;
      activeFiles: Set<string>;
    }
  >();

  for (const file of allTargetFiles) {
    const map = effectiveByFile.get(file);
    if (!map) continue;
    for (const [ruleId, setting] of map) {
      if (setting.severity === 'off') continue;
      const groupKey = `${ruleId}\0${setting.optionsKey}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          ruleId,
          options: setting.options,
          activeFiles: new Set(),
        };
        groups.set(groupKey, group);
      }
      group.activeFiles.add(file);
    }
  }

  const rawDrafts: Array<{
    ruleId: string;
    severity: Exclude<RuleSeverity, 'off'>;
    draft: RuleDraftViolation;
  }> = [];

  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'rule-evaluation',
    message: 'Evaluating architecture rules',
  });
  const totalGroups = groups.size;
  const step = progressStep(totalGroups);
  let completedGroups = 0;

  for (const group of groups.values()) {
    const rule = registry.get(group.ruleId);
    if (!rule) continue;
    const evaluate = () =>
      rule.evaluate({
        analysis,
        graph,
        workspace,
        model: workspaceModel,
        classification,
        options: group.options,
        activeFiles: group.activeFiles,
      });
    const drafts = input.timings
      ? input.timings.measure('ruleEvaluation', evaluate)
      : evaluate();
    completedGroups += 1;
    if (
      completedGroups === 1 ||
      completedGroups === totalGroups ||
      completedGroups % step === 0
    ) {
      emitProgress(onProgress, {
        type: 'progress',
        stage: 'rule-evaluation',
        completed: completedGroups,
        total: totalGroups,
        message: `Evaluated ${completedGroups}/${totalGroups} rule group(s)`,
      });
    }
    for (const draft of drafts) {
      // A rule evaluated for one option group must not attribute a finding to a
      // source or manifest governed by another option group.
      if (effectiveByFile.has(draft.file) && !group.activeFiles.has(draft.file))
        continue;
      const directSetting = effectiveByFile.get(draft.file)?.get(group.ruleId);
      const directorySettings = !effectiveByFile.has(draft.file)
        ? [...group.activeFiles]
            .filter((file) => file.startsWith(`${draft.file}/`))
            .map((file) => effectiveByFile.get(file)?.get(group.ruleId))
            .filter((setting): setting is EffectiveRuleSetting => !!setting)
        : [];
      const rank: Record<RuleSeverity, number> = {
        off: 0,
        info: 1,
        warn: 2,
        error: 3,
      };
      const targetSetting =
        directSetting ??
        directorySettings.sort(
          (a, b) => rank[b.severity] - rank[a.severity],
        )[0];
      const effectiveSeverity = targetSetting?.severity ?? 'off';
      if (effectiveSeverity === 'off') continue;
      // For directory violations, draft.file is a directory path: check if any active file resides under it.
      if (
        !effectiveByFile.has(draft.file) &&
        ![...group.activeFiles].some((f) => f.startsWith(`${draft.file}/`))
      ) {
        continue;
      }
      rawDrafts.push({
        ruleId: group.ruleId,
        severity: effectiveSeverity,
        draft,
      });
    }
  }

  // A single cycle can be observed by multiple option groups. Collapse the
  // same component while preserving the strongest active severity.
  const cycleDrafts = new Map<string, (typeof rawDrafts)[number]>();
  const otherDrafts: typeof rawDrafts = [];
  const severityRank = { info: 1, warn: 2, error: 3 };
  for (const item of rawDrafts) {
    const key =
      item.ruleId === 'no-circular-dependencies'
        ? item.draft.fingerprintKey
        : undefined;
    if (!key) {
      otherDrafts.push(item);
      continue;
    }
    const previous = cycleDrafts.get(key);
    if (
      !previous ||
      severityRank[item.severity] > severityRank[previous.severity] ||
      (item.severity === previous.severity &&
        item.draft.file.localeCompare(previous.draft.file, 'en') < 0)
    )
      cycleDrafts.set(key, item);
  }
  rawDrafts.splice(
    0,
    rawDrafts.length,
    ...otherDrafts,
    ...cycleDrafts.values(),
  );

  // Sort deterministically before assigning occurrence-disambiguated fingerprints
  rawDrafts.sort((a, b) => {
    const fileCmp = a.draft.file.localeCompare(b.draft.file, 'en');
    if (fileCmp !== 0) return fileCmp;
    const ruleCmp = a.ruleId.localeCompare(b.ruleId, 'en');
    if (ruleCmp !== 0) return ruleCmp;
    const lineCmp = a.draft.line - b.draft.line;
    if (lineCmp !== 0) return lineCmp;
    const colCmp = a.draft.column - b.draft.column;
    if (colCmp !== 0) return colCmp;
    return (a.draft.target ?? '').localeCompare(b.draft.target ?? '', 'en');
  });

  const occurrenceCounters = new Map<string, number>();
  const violations: RuleViolation[] = [];
  const seenFingerprints = new Set<string>();

  for (const item of rawDrafts) {
    const baseIdentity = JSON.stringify(
      computeViolationIdentityParts(item.ruleId, item.draft),
    );
    const occurrence = occurrenceCounters.get(baseIdentity) ?? 0;
    occurrenceCounters.set(baseIdentity, occurrence + 1);
    const fingerprint = computeViolationFingerprint(
      item.ruleId,
      item.draft,
      occurrence,
    );
    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);
    violations.push({
      ...item.draft,
      ruleId: item.ruleId,
      severity: item.severity,
      fingerprint,
    });
  }

  const errors = violations.filter((v) => v.severity === 'error').length;
  const warnings = violations.filter((v) => v.severity === 'warn').length;
  const info = violations.filter((v) => v.severity === 'info').length;
  const activeRules = [
    ...new Set([...groups.values()].map((g) => g.ruleId)),
  ].sort((a, b) => a.localeCompare(b, 'en'));
  emitProgress(onProgress, {
    type: 'stage-complete',
    stage: 'rule-evaluation',
    message: `Evaluated ${activeRules.length} active rule(s)`,
  });

  return {
    schemaVersion: 1,
    root: analysis.root,
    configDigest: computeConfigDigest(config),
    ...(config.architecture?.preset
      ? { preset: config.architecture.preset }
      : {}),
    activeRules,
    violations,
    summary: {
      errors,
      warnings,
      info,
      total: violations.length,
      passed: errors === 0,
    },
  };
}
