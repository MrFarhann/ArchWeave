import { realpathSync } from 'node:fs';
import path from 'node:path';
import {
  checkWorkspace,
  type CheckWorkspaceOptions,
  type WorkspaceCheckReport,
} from '../analysis-service.js';
import {
  getGlobMatcher,
  matchesArchitectureSelector,
} from '../architecture/classify.js';
import {
  ARCHITECTURE_PRESETS,
  type ArchitecturePreset,
  type NamingRuleConfig,
  type NamingStyle,
} from '../architecture/types.js';
import type {
  BuiltContextBundle,
  ContextFileEntry,
  ContextModuleReference,
  ContextProfile,
  ContextRankingWeights,
  ContextRetrievalRequest,
  ContextTaskKind,
  ContextTokenEstimate,
} from '../contracts/index.js';
import { prepareEffectivePolicy } from '../rules/engine.js';
import {
  createDefaultRuleRegistry,
  type RuleRegistry,
} from '../rules/registry.js';

const defaultFiles = 12;
const maximumFiles = 50;
const defaultTokens = 4_000;
const maximumTokens = 32_000;
const maximumTraversalNodes = 10_000;
const defaultWeights: ContextRankingWeights = {
  path: 100,
  exactSymbol: 260,
  partialSymbol: 120,
  package: 80,
  module: 90,
  layer: 75,
  feature: 95,
  domain: 95,
  dependency: 60,
  dependent: 50,
  test: 30,
};
const testPath =
  /(?:^|\/)(?:__tests__|tests?)(?:\/|$)|\.(?:test|spec)\.[^/]+$/i;

type ResolvedContextTaskKind = Exclude<ContextTaskKind, 'auto'>;

interface ResolvedContextProfileSettings {
  maxFiles: number;
  maxTokens: number;
  traversalDepth: number;
  includeTests: boolean;
  includeImpact: boolean;
  includeReasons: boolean;
  includeScores: boolean;
  includeEffectiveRules: boolean | 'active';
  includeLimitations: boolean;
  includeEmptyNamingConventions: boolean;
}

const validProfiles = new Set<ContextProfile>([
  'compact',
  'standard',
  'detailed',
]);

const validTaskKinds = new Set<ContextTaskKind>([
  'auto',
  'edit',
  'add-feature',
  'refactor',
  'fix-violation',
  'investigate-dependency',
]);

function resolveTaskKind(
  requested: ContextTaskKind | undefined,
  query: string,
): ResolvedContextTaskKind {
  if (requested !== undefined && !validTaskKinds.has(requested))
    throw new Error(
      'taskKind must be one of auto, edit, add-feature, refactor, fix-violation, investigate-dependency',
    );
  if (requested && requested !== 'auto') return requested;
  const normalized = query.toLowerCase();
  if (
    /\b(?:fix|violation|violations|forbidden|boundary|boundaries|rule|rules|disallow|illegal|lint)\b/i.test(
      normalized,
    )
  )
    return 'fix-violation';
  if (
    /\b(?:refactor|extract|split|move|rename|decouple|cleanup|clean)\b/i.test(
      normalized,
    )
  )
    return 'refactor';
  if (
    /\b(?:depend|dependent|dependents|dependency|dependencies|impact|path|imports|import|caller|callers|consumer|consumers|blast|trace)\b/i.test(
      normalized,
    )
  )
    return 'investigate-dependency';
  if (
    /\b(?:add|create|new|feature|implement|scaffold|introduce)\b/i.test(
      normalized,
    )
  )
    return 'add-feature';
  return 'edit';
}

function resolveProfileSettings(
  request: ContextRetrievalRequest,
  taskKind: ResolvedContextTaskKind,
): ResolvedContextProfileSettings {
  if (request.profile !== undefined && !validProfiles.has(request.profile))
    throw new Error('profile must be one of compact, standard, detailed');
  if (
    request.includeReasons !== undefined &&
    typeof request.includeReasons !== 'boolean'
  )
    throw new Error('includeReasons must be a boolean');
  if (
    request.includeScores !== undefined &&
    typeof request.includeScores !== 'boolean'
  )
    throw new Error('includeScores must be a boolean');
  if (
    request.includeLimitations !== undefined &&
    typeof request.includeLimitations !== 'boolean'
  )
    throw new Error('includeLimitations must be a boolean');
  if (
    request.includeEffectiveRules !== undefined &&
    typeof request.includeEffectiveRules !== 'boolean' &&
    request.includeEffectiveRules !== 'active'
  )
    throw new Error("includeEffectiveRules must be a boolean or 'active'");

  const profile = request.profile;
  const defaults: ResolvedContextProfileSettings =
    profile === 'compact'
      ? {
          maxFiles: 6,
          maxTokens: 1_500,
          traversalDepth: 1,
          includeTests: false,
          includeImpact:
            taskKind === 'refactor' || taskKind === 'investigate-dependency',
          includeReasons: false,
          includeScores: false,
          includeEffectiveRules: false,
          includeLimitations: false,
          includeEmptyNamingConventions: false,
        }
      : profile === 'standard'
        ? {
            maxFiles: 12,
            maxTokens: 4_000,
            traversalDepth: taskKind === 'investigate-dependency' ? 2 : 1,
            includeTests: true,
            includeImpact:
              taskKind === 'refactor' || taskKind === 'investigate-dependency',
            includeReasons: true,
            includeScores: false,
            includeEffectiveRules: 'active',
            includeLimitations: false,
            includeEmptyNamingConventions: false,
          }
        : profile === 'detailed'
          ? {
              maxFiles: 20,
              maxTokens: 8_000,
              traversalDepth: 2,
              includeTests: true,
              includeImpact: true,
              includeReasons: true,
              includeScores: true,
              includeEffectiveRules: true,
              includeLimitations: true,
              includeEmptyNamingConventions: true,
            }
          : {
              maxFiles: defaultFiles,
              maxTokens: defaultTokens,
              traversalDepth:
                request.taskKind !== undefined &&
                taskKind === 'investigate-dependency'
                  ? 2
                  : 1,
              includeTests: true,
              includeImpact:
                request.taskKind !== undefined &&
                (taskKind === 'refactor' ||
                  taskKind === 'investigate-dependency'),
              includeReasons: true,
              includeScores: true,
              includeEffectiveRules: true,
              includeLimitations: true,
              includeEmptyNamingConventions: true,
            };

  return {
    maxFiles: limit(
      request.maxFiles,
      defaults.maxFiles,
      maximumFiles,
      'maxFiles',
    ),
    maxTokens: limit(
      request.maxTokens,
      defaults.maxTokens,
      maximumTokens,
      'maxTokens',
    ),
    traversalDepth: request.traversalDepth ?? defaults.traversalDepth,
    includeTests: request.includeTests ?? defaults.includeTests,
    includeImpact: request.includeImpact ?? defaults.includeImpact,
    includeReasons: request.includeReasons ?? defaults.includeReasons,
    includeScores: request.includeScores ?? defaults.includeScores,
    includeEffectiveRules:
      request.includeEffectiveRules ?? defaults.includeEffectiveRules,
    includeLimitations:
      request.includeLimitations ?? defaults.includeLimitations,
    includeEmptyNamingConventions: defaults.includeEmptyNamingConventions,
  };
}

function fileNamingConvention(
  file: string,
  packageRelativeFile: string,
  modelRules: readonly NamingRuleConfig[],
  setting:
    | { severity: 'off' | 'info' | 'warn' | 'error'; options: unknown }
    | undefined,
): NonNullable<ContextFileEntry['namingConventions']> {
  if (!setting || setting.severity === 'off') return [];
  const options = setting.options as {
    rules: NamingRuleConfig[];
    defaultStyle?: NamingStyle;
    ignore: string[];
  };
  const patterns = (value: string | string[] | undefined) =>
    value ? (typeof value === 'string' ? [value] : value) : [];
  const matches = (list: readonly string[], target: string) =>
    list.some((item) => getGlobMatcher(item)(target));
  if (matches(options.ignore, file)) return [];
  let selected: NamingRuleConfig | undefined;
  for (const rule of [...modelRules, ...options.rules]) {
    const ignored = patterns(rule.ignore);
    if (matches(ignored, file) || matches(ignored, packageRelativeFile))
      continue;
    const included = patterns(rule.match);
    if (
      !included.length ||
      matches(included, file) ||
      matches(included, packageRelativeFile)
    )
      selected = rule;
  }
  selected ??= options.defaultStyle
    ? { style: options.defaultStyle }
    : undefined;
  if (!selected) return [];
  return [
    {
      kind: 'file',
      severity: setting.severity,
      ...(selected.style ? { style: selected.style } : {}),
      hasRegex: Boolean(selected.regex),
      hasPrefix: Boolean(selected.prefix),
      hasSuffix: Boolean(selected.suffix),
      stripAllExtensions: selected.stripAllExtensions ?? true,
    },
  ];
}

/** Resolve report policy identically for all context consumers. */
export function prepareContextPolicy(
  report: WorkspaceCheckReport,
  ruleRegistry?: RuleRegistry,
) {
  if (
    report.check.preset &&
    !ARCHITECTURE_PRESETS.includes(report.check.preset as ArchitecturePreset)
  )
    throw new Error('Analysis report contains an unknown architecture preset');
  const config = report.check.preset
    ? {
        ...(report.config ?? { schemaVersion: 1 as const }),
        architecture: {
          ...(report.config?.architecture ?? {}),
          preset: report.check.preset as ArchitecturePreset,
        },
      }
    : report.config;
  return prepareEffectivePolicy({
    analysis: report.analysis,
    workspace: report.workspace,
    config,
    registry: ruleRegistry,
  });
}

function limit(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const number = value ?? fallback;
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum)
    throw new Error(`${name} must be an integer between 1 and ${maximum}`);
  return number;
}

function rankingWeights(
  input: ContextRetrievalRequest['rankingWeights'],
): ContextRankingWeights {
  if (input === undefined) return defaultWeights;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('rankingWeights must be an object of integer weights');
  const output = { ...defaultWeights };
  for (const [key, value] of Object.entries(input)) {
    if (
      !Object.hasOwn(defaultWeights, key) ||
      !Number.isSafeInteger(value) ||
      (value as number) < 0 ||
      (value as number) > 1000
    )
      throw new Error(
        'rankingWeights must contain known keys with integers from 0 to 1000',
      );
    output[key as keyof ContextRankingWeights] = value as number;
  }
  return output;
}

function relativeTarget(
  root: string,
  input: string,
  known: ReadonlySet<string>,
): string {
  if (
    !input ||
    path.isAbsolute(input) ||
    path.win32.isAbsolute(input) ||
    input.includes('\\') ||
    input.split('/').some((part) => part === '..' || part === '.')
  )
    throw new Error(
      'Target file must be a workspace-relative discovered source file',
    );
  const target = path.resolve(root, ...input.split('/'));
  const relative = path.relative(root, target);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error('Target file must be inside the workspace');
  const key = relative.split(path.sep).join('/');
  if (!known.has(key))
    throw new Error(`Target file was not discovered: ${key}`);
  return key;
}

/** Build bounded local context from an existing workspace analysis. No source files are read. */
export function buildContext(
  report: WorkspaceCheckReport,
  request: ContextRetrievalRequest,
  options: { ruleRegistry?: RuleRegistry } = {},
): BuiltContextBundle {
  const root = report.analysis.root;
  if (
    realpathSync.native(path.resolve(request.root)) !==
    realpathSync.native(root)
  )
    throw new Error('Context request root must match the analyzed workspace');
  const rawQuery =
    typeof request.query === 'string' ? request.query.trim() : '';
  const taskKind = resolveTaskKind(request.taskKind, rawQuery);
  const settings = resolveProfileSettings(request, taskKind);
  const maxFiles = settings.maxFiles;
  const maxTokens = settings.maxTokens;
  const weights = rankingWeights(request.rankingWeights);
  const traversalDepth = settings.traversalDepth;
  if (
    !Number.isSafeInteger(traversalDepth) ||
    traversalDepth < 0 ||
    traversalDepth > 5
  )
    throw new Error('traversalDepth must be an integer between 0 and 5');
  if (
    request.query !== undefined &&
    (typeof request.query !== 'string' || request.query.length > 2_000)
  )
    throw new Error('query must be a string of at most 2000 characters');
  if (
    request.includeTests !== undefined &&
    typeof request.includeTests !== 'boolean'
  )
    throw new Error('includeTests must be a boolean');
  if (
    request.includeImpact !== undefined &&
    typeof request.includeImpact !== 'boolean'
  )
    throw new Error('includeImpact must be a boolean');
  if (
    request.targetFiles !== undefined &&
    (!Array.isArray(request.targetFiles) ||
      request.targetFiles.length > 50 ||
      request.targetFiles.some((file) => typeof file !== 'string'))
  )
    throw new Error('targetFiles must contain at most 50 file paths');
  const query = request.query?.trim() ?? '';
  const known = new Set(report.analysis.files);
  const targets = [
    ...new Set(
      (request.targetFiles ?? []).map((file) =>
        relativeTarget(root, file, known),
      ),
    ),
  ].sort();
  if (!query && !targets.length)
    throw new Error('Context requires a query or at least one target file');
  const policy = prepareContextPolicy(report, options.ruleRegistry);
  const stopWords = new Set([
    'a',
    'an',
    'and',
    'as',
    'at',
    'by',
    'for',
    'from',
    'in',
    'into',
    'is',
    'it',
    'of',
    'on',
    'or',
    'the',
    'to',
    'with',
    'all',
  ]);
  const rawTerms = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}_-]+/u)
        .filter(Boolean),
    ),
  ];
  const filteredTerms = rawTerms.filter((term) => !stopWords.has(term));
  const terms = filteredTerms.length > 0 ? filteredTerms : rawTerms;
  const hasAnySignalWeight =
    weights.path > 0 ||
    weights.exactSymbol > 0 ||
    weights.partialSymbol > 0 ||
    weights.package > 0 ||
    weights.module > 0 ||
    weights.layer > 0 ||
    weights.feature > 0 ||
    weights.domain > 0 ||
    weights.dependency > 0 ||
    weights.dependent > 0 ||
    weights.test > 0;
  const queryMentionsTests = terms.some(
    (term) =>
      term === 'test' ||
      term === 'tests' ||
      term === 'spec' ||
      term === 'specs',
  );
  const targetSet = new Set(targets);
  const candidates = new Map<string, { score: number; reasons: Set<string> }>();
  const add = (file: string, score: number, reason: string) => {
    if (
      !known.has(file) ||
      (!settings.includeTests && testPath.test(file) && !targetSet.has(file))
    )
      return;
    const current = candidates.get(file) ?? {
      score: 0,
      reasons: new Set<string>(),
    };
    if (!current.reasons.has(reason) && current.reasons.size < 24) {
      current.score += score;
      current.reasons.add(reason);
    }
    candidates.set(file, current);
  };
  for (const file of targets) add(file, 1_000, 'explicit target');
  for (const file of report.analysis.files) {
    const isTest = testPath.test(file) && !targetSet.has(file);
    const lower = file.toLowerCase();
    const baseStem = path.posix
      .basename(lower)
      .replace(/\.(?:test|spec)\.[^/.]+$/i, '')
      .replace(/\.(?:[cm]?[jt]sx?)$/i, '');
    const matched = terms.filter((term) => lower.includes(term));
    const baseMatched = terms.filter((term) => baseStem.includes(term));
    if (matched.length && weights.path > 0) {
      let score = weights.path + matched.length;
      if (baseMatched.length && !isTest) {
        score +=
          Math.max(1, Math.round(weights.path * 0.4)) + baseMatched.length;
      } else if (isTest && !queryMentionsTests) {
        score = baseMatched.length
          ? Math.max(1, Math.round(weights.path * 0.2)) + baseMatched.length * 2
          : Math.max(1, Math.round(score * 0.15));
      }
      add(file, score, `path matches: ${matched.join(', ')}`);
    }
    const cls = policy.classification.classifications.get(file);
    if (!cls) continue;
    for (const [label, value, weight] of [
      ['package', cls.packageName, weights.package],
      ['configured module', cls.module, weights.module],
      ['configured layer', cls.layer, weights.layer],
      ['configured feature', cls.featureName, weights.feature],
      ['configured domain', cls.domainName, weights.domain],
    ] as const) {
      if (!value) continue;
      const matching = terms.filter((term) =>
        value.toLowerCase().includes(term),
      );
      if (matching.length && weight > 0) {
        let score = weight + matching.length;
        if (isTest && !queryMentionsTests) {
          score = Math.max(1, Math.round(score * 0.15));
        }
        add(file, score, `${label} matches: ${value}`);
      }
    }
  }
  const bestSymbolByFile = new Map<string, { score: number; reason: string }>();
  for (const symbol of report.analysis.symbols) {
    const name = symbol.name.toLowerCase();
    const matched = terms.filter((term) => name.includes(term));
    if (!matched.length) continue;
    const exact = name === query.toLowerCase() || terms.includes(name);
    const weight = exact ? weights.exactSymbol : weights.partialSymbol;
    if (weight === 0) continue;
    const score = weight + matched.length;
    const reason = `${exact ? 'exact' : 'partial'} symbol matches: ${symbol.name}`;
    const current = bestSymbolByFile.get(symbol.file);
    if (
      !current ||
      score > current.score ||
      (score === current.score &&
        reason.localeCompare(current.reason, 'en') < 0)
    )
      bestSymbolByFile.set(symbol.file, { score, reason });
  }
  for (const [file, match] of bestSymbolByFile)
    add(file, match.score, match.reason);
  // Keep direct-edge behavior unchanged, then traverse further using a bounded,
  // cycle-safe breadth-first search over resolved source relationships only.
  const nonTestAnchors = [...candidates.keys()].filter(
    (file) => !testPath.test(file) || targetSet.has(file),
  );
  const anchors = new Set(
    queryMentionsTests || !nonTestAnchors.length
      ? candidates.keys()
      : nonTestAnchors,
  );
  let traversalTruncated = false;
  if (traversalDepth > 0) {
    for (const edge of report.analysis.edges) {
      if (edge.resolution !== 'resolved' || !edge.to) continue;
      if (weights.dependency > 0 && anchors.has(edge.from)) {
        const originScore = candidates.get(edge.from)?.score ?? 0;
        const relevanceBonus =
          originScore >= 250
            ? Math.min(
                Math.round(weights.dependency * 0.5),
                Math.round(originScore / 10),
              )
            : 0;
        add(
          edge.to,
          weights.dependency + relevanceBonus,
          `static dependency of ${edge.from}`,
        );
      }
      if (
        weights.dependent > 0 &&
        settings.includeImpact &&
        anchors.has(edge.to)
      ) {
        const directTargetCallerBonus =
          targetSet.has(edge.to) &&
          (taskKind === 'investigate-dependency' || taskKind === 'refactor')
            ? weights.dependent * 2
            : 0;
        add(
          edge.from,
          weights.dependent + directTargetCallerBonus,
          `static dependent of ${edge.to}`,
        );
      }
    }
  }
  if (traversalDepth > 1) {
    const walk = (reverse: boolean, weight: number) => {
      if (weight === 0 || (reverse && !settings.includeImpact)) return;
      if (anchors.size > maximumTraversalNodes) {
        traversalTruncated = true;
        return;
      }
      let stopped = false;
      const visited = new Set(anchors);
      let frontier = new Map([...anchors].sort().map((file) => [file, file]));
      for (let depth = 1; depth <= traversalDepth && frontier.size; depth++) {
        const next = new Map<string, string>();
        for (const edge of report.analysis.edges) {
          if (edge.resolution !== 'resolved' || !edge.to) continue;
          const from = reverse ? edge.to : edge.from;
          const to = reverse ? edge.from : edge.to;
          const origin = frontier.get(from);
          if (!origin || !known.has(to) || visited.has(to)) continue;
          const previous = next.get(to);
          if (!previous || origin.localeCompare(previous, 'en') < 0)
            next.set(to, origin);
        }
        frontier = new Map();
        for (const [file, origin] of [...next].sort(([a], [b]) =>
          a.localeCompare(b, 'en'),
        )) {
          if (visited.size >= maximumTraversalNodes) {
            traversalTruncated = true;
            stopped = true;
            break;
          }
          visited.add(file);
          frontier.set(file, origin);
          if (depth > 1)
            add(
              file,
              Math.max(1, Math.floor(weight / depth)),
              `static ${reverse ? 'dependent' : 'dependency'} at depth ${depth} from ${origin}`,
            );
        }
        if (stopped) break;
      }
    };
    walk(false, weights.dependency);
    walk(true, weights.dependent);
  }
  if (settings.includeTests) {
    const stemScores = new Map<string, number>();
    for (const file of anchors) {
      const stem = path.posix
        .basename(file)
        .replace(/\.(?:[cm]?[jt]sx?)$/i, '')
        .toLowerCase();
      if (!stem) continue;
      const score = candidates.get(file)?.score ?? 0;
      const prev = stemScores.get(stem) ?? -1;
      if (score > prev) stemScores.set(stem, score);
    }
    for (const file of report.analysis.files) {
      if (!testPath.test(file)) continue;
      const base = path.posix
        .basename(file)
        .toLowerCase()
        .replace(/\.(?:test|spec)\.[^/.]+$/i, '');
      const anchorScore = base ? stemScores.get(base) : undefined;
      if (weights.test > 0 && anchorScore !== undefined) {
        add(
          file,
          weights.test + Math.min(10, Math.round(anchorScore / 50)),
          'test filename matches a selected source file',
        );
      }
    }
  }
  if (candidates.size > 0 && hasAnySignalWeight) {
    if (taskKind === 'fix-violation') {
      const filesWithViolations = new Set(
        report.check.violations.map((item) => item.file),
      );
      const boost = weights.dependency > 0 ? weights.dependency * 2 : 50;
      for (const file of [...candidates.keys()]) {
        if (filesWithViolations.has(file))
          add(file, boost, 'file has active architecture violation');
      }
    } else if (taskKind === 'refactor') {
      const boost = Math.max(
        1,
        Math.round(
          (weights.dependent || weights.dependency || weights.module) * 0.3,
        ),
      );
      for (const file of [...candidates.keys()]) {
        if (
          !testPath.test(file) &&
          policy.classification.classifications.get(file)?.isPublicApi
        )
          add(file, boost, 'public API surface for refactoring');
      }
    } else if (taskKind === 'add-feature') {
      const sliceWeight = weights.module + weights.feature + weights.domain;
      const boost = Math.max(1, Math.round(sliceWeight / 6 || 20));
      for (const file of [...candidates.keys()]) {
        if (
          !testPath.test(file) &&
          policy.classification.classifications.get(file)?.isPublicApi
        )
          add(file, boost, 'module public API entrypoint');
      }
    }
  }
  const ranked = [...candidates.entries()].sort(
    ([a, x], [b, y]) =>
      Number(targetSet.has(b)) - Number(targetSet.has(a)) ||
      y.score - x.score ||
      a.localeCompare(b, 'en'),
  );
  const staticLimitations = [
    'Scores are deterministic ranking signals, not probabilities.',
    'Context contains paths and symbol metadata, not source text; static relationships and test matching are incomplete.',
    'Naming details cover selected file rules only; directory naming and custom pattern values are not included.',
  ];
  const dynamicLimitations = [
    ...(traversalTruncated
      ? [
          `Graph expansion stopped after ${maximumTraversalNodes} nodes; results may be incomplete.`,
        ]
      : []),
    ...(report.analysis.diagnostics.some(
      (item) => item.category === 'incomplete',
    )
      ? ['Analysis is incomplete; results may omit files or relationships.']
      : []),
  ];
  const limitations = settings.includeLimitations
    ? [...staticLimitations, ...dynamicLimitations]
    : dynamicLimitations;
  const result: {
    schemaVersion: 1;
    root: string;
    profile?: ContextProfile;
    taskKind?: ResolvedContextTaskKind;
    task?: string;
    files: ContextFileEntry[];
    relevantPackages: string[];
    relevantModules: ContextModuleReference[];
    relatedTests: string[];
    affectedModules: ContextModuleReference[];
    boundaryConstraints: string[];
    symbols: Array<{
      file: string;
      name: string;
      kind: string;
      line: number;
      column: number;
    }>;
    violations: Array<{
      ruleId: string;
      severity: 'info' | 'warn' | 'error';
      file: string;
      line: number;
      column: number;
      fingerprint: string;
    }>;
    limitations: string[];
    truncated: boolean;
    estimatedTokens: number;
    tokenEstimate: ContextTokenEstimate;
  } = {
    schemaVersion: 1,
    root,
    ...(request.profile ? { profile: request.profile } : {}),
    ...(request.profile || request.taskKind ? { taskKind } : {}),
    ...(query ? { task: query } : {}),
    files: [],
    relevantPackages: [],
    relevantModules: [],
    relatedTests: [],
    affectedModules: [],
    boundaryConstraints: [],
    symbols: [],
    violations: [],
    limitations,
    truncated: traversalTruncated,
    estimatedTokens: 0,
    tokenEstimate: {
      estimatedTokens: 0,
      budgetTokens: maxTokens,
      chars: 0,
      bytes: 0,
      method: 'json-chars-div-4-heuristic',
    },
  };
  const measureSize = () => {
    const serialized = JSON.stringify(result);
    return {
      chars: serialized.length,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      estimatedTokens: Math.ceil(serialized.length / 4),
    };
  };
  const estimate = () => measureSize().estimatedTokens;
  // Reserve room for growing token/byte counters and truncated:true transition.
  const fits = () => estimate() + 8 <= maxTokens;
  if (!fits())
    throw new Error('maxTokens is too small for the context response metadata');
  for (const [file, candidate] of ranked) {
    if (result.files.length >= maxFiles) {
      result.truncated = true;
      continue;
    }
    const cls = policy.classification.classifications.get(file);
    const fileSettings = policy.effectiveByFile.get(file);
    const model =
      policy.classification.modelByFile.get(file) ?? policy.workspaceModel;
    const naming = fileNamingConvention(
      file,
      cls?.packageRelativeFile ?? file,
      model.naming.files ?? [],
      fileSettings?.get('file-naming-convention'),
    );
    const effectiveRules =
      settings.includeEffectiveRules === false
        ? undefined
        : [...(fileSettings?.entries() ?? [])]
            .filter(
              ([, setting]) =>
                settings.includeEffectiveRules === true ||
                setting.severity !== 'off',
            )
            .map(([ruleId, setting]) => ({
              ruleId,
              severity: setting.severity,
            }))
            .sort((a, b) => a.ruleId.localeCompare(b.ruleId, 'en'));
    const entry: ContextFileEntry = {
      file,
      packagePath: cls?.packagePath ?? '.',
      ...(cls?.module ? { module: cls.module } : {}),
      ...(cls?.layer ? { layer: cls.layer } : {}),
      ...(cls?.feature ? { feature: cls.feature } : {}),
      ...(cls?.domain ? { domain: cls.domain } : {}),
      isPublicApi: cls?.isPublicApi ?? false,
      ...(cls ? { isInternal: cls.isInternal } : {}),
      ...(effectiveRules !== undefined ? { effectiveRules } : {}),
      ...(settings.includeEmptyNamingConventions || naming.length > 0
        ? { namingConventions: naming }
        : {}),
      ...(settings.includeReasons
        ? { relevanceReason: [...candidate.reasons].sort().join('; ') }
        : {}),
      ...(settings.includeScores ? { score: candidate.score } : {}),
    };
    result.files.push(entry);
    if (!fits()) {
      result.files.pop();
      result.truncated = true;
    }
  }
  const selected = new Set(result.files.map((entry) => entry.file));
  const constraints = new Set<string>();
  for (const file of selected) {
    const cls = policy.classification.classifications.get(file);
    if (!cls) continue;
    const rules = policy.effectiveByFile.get(file);
    const setting = rules?.get('no-forbidden-imports');
    const model =
      policy.classification.modelByFile.get(file) ?? policy.workspaceModel;
    if (setting && setting.severity !== 'off') {
      const extra =
        (setting.options as { boundaries?: typeof model.boundaries })
          .boundaries ?? [];
      for (const boundary of [...model.boundaries, ...extra]) {
        const from =
          typeof boundary.from === 'string' ? [boundary.from] : boundary.from;
        if (
          !from.some((selector) => matchesArchitectureSelector(cls, selector))
        )
          continue;
        constraints.add(
          `${file}: no-forbidden-imports (${setting.severity}), from ${from.join(', ')}${boundary.disallow ? ` disallow ${boundary.disallow.join(', ')}` : ''}${boundary.allow ? ` allow ${boundary.allow.join(', ')}` : ''}${boundary.dependencyKind && boundary.dependencyKind !== 'all' ? ` (${boundary.dependencyKind} dependencies)` : ''}${boundary.allowTypeOnly ? ' (type-only imports allowed)' : ''}`,
        );
      }
    }
    const layerSetting = rules?.get('no-layer-violations');
    const layer =
      cls.layer && cls.layerRank !== undefined
        ? model.layers.find((item) => item.name === cls.layer)
        : undefined;
    if (layer && layerSetting && layerSetting.severity !== 'off') {
      const opts = layerSetting.options as {
        allowSameLayer: boolean;
        ignoreTypeOnly: boolean;
      };
      const crossLayer = layer.allowedTargets
        ? `cross-layer targets limited to ${layer.allowedTargets.join(', ') || 'none'}`
        : 'higher/outer-ranked target layers disallowed';
      constraints.add(
        `${file}: no-layer-violations (${layerSetting.severity}), layer ${layer.name}; ${crossLayer}${layer.disallowedTargets?.length ? `; explicitly disallowed layers: ${layer.disallowedTargets.join(', ')}` : ''}; same-layer imports ${opts.allowSameLayer && layer.allowSameLayer ? 'allowed unless explicitly disallowed' : 'disallowed'}${opts.ignoreTypeOnly ? '; type-only imports exempt' : ''}`,
      );
    }
    for (const [ruleId, slice] of [
      ['no-cross-feature-imports', cls.feature],
      ['no-cross-domain-imports', cls.domain],
    ] as const) {
      const sliceSetting = rules?.get(ruleId);
      if (!slice || !sliceSetting || sliceSetting.severity === 'off') continue;
      const opts = sliceSetting.options as {
        allow: readonly unknown[];
        ignoreTypeOnly: boolean;
        allowPublicApi: boolean;
      };
      constraints.add(
        `${file}: ${ruleId} (${sliceSetting.severity}), resolved imports to distinct ${ruleId === 'no-cross-feature-imports' ? 'feature slices' : 'domains'} are checked${ruleId === 'no-cross-feature-imports' ? '; files in different known layers are exempt' : ''}${opts.ignoreTypeOnly ? '; type-only imports exempt' : ''}${opts.allowPublicApi ? '; non-internal public API targets exempt' : ''}${opts.allow.length ? '; explicit slice-pair exceptions configured' : ''}`,
      );
    }
    const external = rules?.get('restricted-external-dependencies');
    if (external && external.severity !== 'off') {
      const opts = external.options as {
        disallow: readonly {
          package: string;
          from?: readonly string[];
          allowTypeOnly?: boolean;
        }[];
        allowOnly: readonly {
          from: readonly string[];
          packages: readonly string[];
          allowTypeOnly?: boolean;
        }[];
        ignoreTypeOnly: boolean;
      };
      const applies = (selectors: readonly string[] | undefined) =>
        !selectors ||
        selectors.some((selector) =>
          matchesArchitectureSelector(cls, selector),
        );
      const exemption = (allowTypeOnly: boolean | undefined) =>
        opts.ignoreTypeOnly || allowTypeOnly
          ? '; type-only imports exempt'
          : '';
      for (const restriction of opts.disallow) {
        if (!applies(restriction.from)) continue;
        constraints.add(
          `${file}: restricted-external-dependencies (${external.severity}), disallow ${restriction.package}${exemption(restriction.allowTypeOnly)}`,
        );
      }
      for (const restriction of opts.allowOnly) {
        if (!applies(restriction.from)) continue;
        constraints.add(
          `${file}: restricted-external-dependencies (${external.severity}), allow only ${restriction.packages.join(', ') || 'no external packages'}${exemption(restriction.allowTypeOnly)}`,
        );
      }
    }
  }
  for (const constraint of [...constraints].sort()) {
    result.boundaryConstraints.push(constraint);
    if (!fits()) {
      result.boundaryConstraints.pop();
      result.truncated = true;
    }
  }
  // Summaries are derived only from selected discovered files. Affected modules
  // additionally require an observed resolved static-dependent ranking signal.
  const packages = new Set<string>();
  const modules = new Map<string, ContextModuleReference>();
  const affected = new Map<string, ContextModuleReference>();
  const tests = new Set<string>();
  for (const file of selected) {
    const cls = policy.classification.classifications.get(file);
    if (!cls) continue;
    packages.add(cls.packagePath);
    if (testPath.test(file)) tests.add(file);
    const isDependent = [...(candidates.get(file)?.reasons ?? [])].some(
      (reason) =>
        reason.startsWith('static dependent of ') ||
        reason.startsWith('static dependent at depth '),
    );
    for (const [kind, key] of [
      ['module', cls.moduleScopeKey],
      ['feature', cls.feature],
      ['domain', cls.domain],
    ] as const) {
      if (!key) continue;
      const item = { packagePath: cls.packagePath, kind, key };
      const id = JSON.stringify([item.packagePath, item.kind, item.key]);
      modules.set(id, item);
      if (isDependent) affected.set(id, item);
    }
  }
  const append = <T>(target: T[], value: T) => {
    target.push(value);
    if (!fits()) {
      target.pop();
      result.truncated = true;
    }
  };
  for (const pkg of [...packages].sort()) append(result.relevantPackages, pkg);
  for (const key of [...modules.keys()].sort())
    append(result.relevantModules, modules.get(key) as ContextModuleReference);
  for (const file of [...tests].sort()) append(result.relatedTests, file);
  for (const key of [...affected.keys()].sort())
    append(result.affectedModules, affected.get(key) as ContextModuleReference);
  for (const violation of report.check.violations.filter(
    (item) =>
      selected.has(item.file) ||
      [...selected].some((file) => file.startsWith(`${item.file}/`)),
  )) {
    result.violations.push({
      ruleId: violation.ruleId,
      severity: violation.severity,
      file: violation.file,
      line: violation.line,
      column: violation.column,
      fingerprint: violation.fingerprint,
    });
    if (!fits()) {
      result.violations.pop();
      result.truncated = true;
    }
  }
  for (const symbol of report.analysis.symbols
    .filter(
      (item) =>
        selected.has(item.file) &&
        terms.some((term) => item.name.toLowerCase().includes(term)),
    )
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file, 'en') ||
        a.line - b.line ||
        a.column - b.column,
    )) {
    result.symbols.push({
      file: symbol.file,
      name: symbol.name,
      kind: symbol.kind,
      line: symbol.line,
      column: symbol.column,
    });
    if (!fits()) {
      result.symbols.pop();
      result.truncated = true;
    }
  }
  for (let iteration = 0; iteration < 10; iteration++) {
    const current = measureSize();
    if (
      current.estimatedTokens === result.estimatedTokens &&
      current.chars === result.tokenEstimate.chars &&
      current.bytes === result.tokenEstimate.bytes
    )
      break;
    result.estimatedTokens = current.estimatedTokens;
    result.tokenEstimate = {
      estimatedTokens: current.estimatedTokens,
      budgetTokens: maxTokens,
      chars: current.chars,
      bytes: current.bytes,
      method: 'json-chars-div-4-heuristic',
    };
  }
  return result;
}

/** Convenience wrapper for callers without a cached analysis. */
export async function retrieveContext(
  request: ContextRetrievalRequest,
  options: CheckWorkspaceOptions = {},
): Promise<BuiltContextBundle> {
  const ruleRegistry =
    options.ruleRegistry ?? createDefaultRuleRegistry(options.adapterRegistry);
  const report = await checkWorkspace(request.root, {
    ...options,
    ruleRegistry,
  });
  return buildContext(report, request, { ruleRegistry });
}
