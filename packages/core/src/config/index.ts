import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isSensitiveComponent } from '../discovery/source-files.js';
import {
  ARCHITECTURE_PRESETS,
  NAMING_STYLES,
  type ArchitectureConfig,
  type ArchitecturePreset,
  type BoundaryRuleConfig,
  type LayerDefinitionConfig,
  type ModuleDefinitionConfig,
  type NamingConfig,
  type NamingRuleConfig,
  type NamingStyle,
  type SliceGroupConfig,
} from '../architecture/types.js';
import { PRESET_DEFINITIONS } from '../architecture/presets.js';
import { BUILTIN_ARCHITECTURE_RULES } from '../rules/builtin.js';
import type { RuleRegistry } from '../rules/registry.js';
import { assertNonEmptyRegExp, isPlainObject } from '../rules/schema.js';
import {
  RULE_SEVERITIES,
  type ArchitectureRule,
  type RuleConfigEntry,
  type RuleSeverity,
} from '../rules/types.js';

export interface ConfigOverride {
  files: string | string[];
  exclude?: string | string[];
  rules: Record<string, RuleConfigEntry>;
}

export interface PackagePolicyConfig {
  architecture?: ArchitectureConfig;
  rules?: Record<string, RuleConfigEntry>;
}

export interface ProjectConfig {
  schemaVersion: 1;
  include?: string[];
  exclude?: string[];
  baseline?: string;
  architecture?: ArchitectureConfig;
  rules?: Record<string, RuleConfigEntry>;
  overrides?: ConfigOverride[];
  packages?: Record<string, PackagePolicyConfig>;
}

export const CONFIG_FILE = 'archweave.config.json';
const MAX_CONFIG_BYTES = 65536;

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'include',
  'exclude',
  'baseline',
  'architecture',
  'rules',
  'overrides',
  'packages',
]);

const ARCHITECTURE_KEYS = new Set([
  'preset',
  'modules',
  'layers',
  'features',
  'domains',
  'publicApi',
  'internal',
  'boundaries',
  'naming',
]);

export type RuleLookup =
  | Pick<RuleRegistry, 'get'>
  | ReadonlyMap<string, ArchitectureRule>;

const BUILTIN_RULE_MAP: ReadonlyMap<string, ArchitectureRule> = new Map(
  BUILTIN_ARCHITECTURE_RULES.map((rule) => [rule.id, rule]),
);

function lookupRule(
  lookup: RuleLookup,
  ruleId: string,
): ArchitectureRule | undefined {
  return lookup instanceof Map
    ? lookup.get(ruleId)
    : (lookup as Pick<RuleRegistry, 'get'>).get(ruleId);
}

function assertString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `Invalid configuration (${label}): expected non-empty string`,
    );
  }
  return value;
}

function assertStringOrArray(value: unknown, label: string): string | string[] {
  if (typeof value === 'string') {
    if (!value)
      throw new Error(`Invalid configuration (${label}): empty string`);
    return value;
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === 'string' && entry.length > 0)
  ) {
    return [...value];
  }
  throw new Error(
    `Invalid configuration (${label}): expected non-empty string or string[]`,
  );
}

function assertOptionalStringList(
  value: unknown,
  label: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.every((entry) => typeof entry === 'string')
  ) {
    throw new Error(`Invalid configuration (${label}): expected string[]`);
  }
  return [...value];
}

function assertNoUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`Unknown configuration key "${key}" in ${label}`);
    }
  }
}

export function parseRuleConfigEntry(
  ruleId: string,
  raw: unknown,
): { severity: RuleSeverity; options: Record<string, unknown> } {
  if (typeof raw === 'string') {
    if (!RULE_SEVERITIES.includes(raw as RuleSeverity)) {
      throw new Error(
        `Invalid severity "${raw}" for rule "${ruleId}": expected ${RULE_SEVERITIES.join(', ')}`,
      );
    }
    return { severity: raw as RuleSeverity, options: {} };
  }
  if (Array.isArray(raw)) {
    if (raw.length < 1 || raw.length > 2) {
      throw new Error(
        `Invalid tuple config for rule "${ruleId}": expected [severity, options?]`,
      );
    }
    const [sev, opts] = raw;
    if (
      typeof sev !== 'string' ||
      !RULE_SEVERITIES.includes(sev as RuleSeverity)
    ) {
      throw new Error(`Invalid severity "${String(sev)}" for rule "${ruleId}"`);
    }
    if (opts !== undefined && !isPlainObject(opts)) {
      throw new Error(`Invalid options object for rule "${ruleId}"`);
    }
    return {
      severity: sev as RuleSeverity,
      options: (opts as Record<string, unknown> | undefined) ?? {},
    };
  }
  if (isPlainObject(raw)) {
    assertNoUnknownKeys(
      raw,
      new Set(['severity', 'options']),
      `rules["${ruleId}"]`,
    );
    const sev = raw.severity;
    if (
      typeof sev !== 'string' ||
      !RULE_SEVERITIES.includes(sev as RuleSeverity)
    ) {
      throw new Error(`Invalid severity "${String(sev)}" for rule "${ruleId}"`);
    }
    if (raw.options !== undefined && !isPlainObject(raw.options)) {
      throw new Error(`Invalid options object for rule "${ruleId}"`);
    }
    return {
      severity: sev as RuleSeverity,
      options: (raw.options as Record<string, unknown> | undefined) ?? {},
    };
  }
  throw new Error(
    `Invalid configuration for rule "${ruleId}": expected severity, [severity, options], or { severity, options }`,
  );
}

function validateRulesMap(
  raw: unknown,
  label: string,
  lookup: RuleLookup,
): Record<string, RuleConfigEntry> {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid configuration (${label}): expected object`);
  }
  const validated: Record<string, RuleConfigEntry> = {};
  for (const [ruleId, entry] of Object.entries(raw)) {
    const rule = lookupRule(lookup, ruleId);
    if (!rule) {
      throw new Error(`Unknown rule "${ruleId}" in ${label}`);
    }
    const parsed = parseRuleConfigEntry(ruleId, entry);
    rule.validateOptions(parsed.options);
    validated[ruleId] =
      Object.keys(parsed.options).length > 0
        ? [parsed.severity, parsed.options]
        : parsed.severity;
  }
  return validated;
}

function validateModuleDef(
  raw: unknown,
  label: string,
): ModuleDefinitionConfig {
  if (typeof raw === 'string' || Array.isArray(raw)) {
    return assertStringOrArray(raw, label);
  }
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid module definition in ${label}`);
  }
  assertNoUnknownKeys(
    raw,
    new Set([
      'pattern',
      'publicApi',
      'internal',
      'allowSameModule',
      'description',
    ]),
    label,
  );
  const pattern = assertStringOrArray(raw.pattern, `${label}.pattern`);
  const publicApi = assertOptionalStringList(
    raw.publicApi,
    `${label}.publicApi`,
  );
  const internal = assertOptionalStringList(raw.internal, `${label}.internal`);
  if (
    raw.allowSameModule !== undefined &&
    typeof raw.allowSameModule !== 'boolean'
  ) {
    throw new Error(`Invalid allowSameModule in ${label}`);
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    throw new Error(`Invalid description in ${label}`);
  }
  return {
    pattern,
    ...(publicApi ? { publicApi } : {}),
    ...(internal ? { internal } : {}),
    ...(raw.allowSameModule !== undefined
      ? { allowSameModule: raw.allowSameModule as boolean }
      : {}),
    ...(raw.description !== undefined
      ? { description: raw.description as string }
      : {}),
  };
}

function validateSliceGroup(raw: unknown, label: string): SliceGroupConfig {
  if (typeof raw === 'string' || Array.isArray(raw)) {
    return assertStringOrArray(raw, label);
  }
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid slice group definition in ${label}`);
  }
  assertNoUnknownKeys(
    raw,
    new Set(['pattern', 'publicApi', 'internal']),
    label,
  );
  const pattern = assertStringOrArray(raw.pattern, `${label}.pattern`);
  const publicApi = assertOptionalStringList(
    raw.publicApi,
    `${label}.publicApi`,
  );
  const internal = assertOptionalStringList(raw.internal, `${label}.internal`);
  return {
    pattern,
    ...(publicApi ? { publicApi } : {}),
    ...(internal ? { internal } : {}),
  };
}

function validateNamingRulesList(
  raw: unknown,
  label: string,
): NamingRuleConfig[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid configuration (${label}): expected array`);
  }
  return raw.map((entry, idx) => {
    const itemLabel = `${label}[${idx}]`;
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid naming rule in ${itemLabel}`);
    }
    assertNoUnknownKeys(
      entry,
      new Set([
        'match',
        'ignore',
        'style',
        'regex',
        'prefix',
        'suffix',
        'stripAllExtensions',
        'message',
      ]),
      itemLabel,
    );
    if (
      entry.style !== undefined &&
      !NAMING_STYLES.includes(entry.style as NamingStyle)
    ) {
      throw new Error(
        `Invalid naming style "${String(entry.style)}" in ${itemLabel}`,
      );
    }
    if (entry.regex !== undefined) {
      assertNonEmptyRegExp(
        itemLabel,
        assertString(entry.regex, `${itemLabel}.regex`),
      );
    }
    if (entry.prefix !== undefined && typeof entry.prefix !== 'string') {
      throw new Error(`Invalid prefix in ${itemLabel}`);
    }
    if (entry.suffix !== undefined && typeof entry.suffix !== 'string') {
      throw new Error(`Invalid suffix in ${itemLabel}`);
    }
    if (
      entry.stripAllExtensions !== undefined &&
      typeof entry.stripAllExtensions !== 'boolean'
    ) {
      throw new Error(`Invalid stripAllExtensions in ${itemLabel}`);
    }
    if (entry.message !== undefined && typeof entry.message !== 'string') {
      throw new Error(`Invalid message in ${itemLabel}`);
    }
    return {
      ...(entry.match !== undefined
        ? { match: assertStringOrArray(entry.match, `${itemLabel}.match`) }
        : {}),
      ...(entry.ignore !== undefined
        ? { ignore: assertStringOrArray(entry.ignore, `${itemLabel}.ignore`) }
        : {}),
      ...(entry.style ? { style: entry.style as NamingStyle } : {}),
      ...(typeof entry.regex === 'string' ? { regex: entry.regex } : {}),
      ...(typeof entry.prefix === 'string' ? { prefix: entry.prefix } : {}),
      ...(typeof entry.suffix === 'string' ? { suffix: entry.suffix } : {}),
      ...(typeof entry.stripAllExtensions === 'boolean'
        ? { stripAllExtensions: entry.stripAllExtensions }
        : {}),
      ...(typeof entry.message === 'string' ? { message: entry.message } : {}),
    };
  });
}

function validateBoundaries(raw: unknown, label: string): BoundaryRuleConfig[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid configuration (${label}): expected array`);
  }
  return raw.map((entry, idx) => {
    const itemLabel = `${label}[${idx}]`;
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid boundary entry in ${itemLabel}`);
    }
    assertNoUnknownKeys(
      entry,
      new Set([
        'from',
        'allow',
        'disallow',
        'dependencyKind',
        'allowTypeOnly',
        'message',
      ]),
      itemLabel,
    );
    const from = assertStringOrArray(entry.from, `${itemLabel}.from`);
    const allow = assertOptionalStringList(entry.allow, `${itemLabel}.allow`);
    const disallow = assertOptionalStringList(
      entry.disallow,
      `${itemLabel}.disallow`,
    );
    if (!allow && !disallow) {
      throw new Error(
        `Boundary in ${itemLabel} must define "allow" or "disallow"`,
      );
    }
    if (
      entry.dependencyKind !== undefined &&
      !['all', 'runtime', 'type'].includes(String(entry.dependencyKind))
    ) {
      throw new Error(`Invalid dependencyKind in ${itemLabel}`);
    }
    if (
      entry.allowTypeOnly !== undefined &&
      typeof entry.allowTypeOnly !== 'boolean'
    ) {
      throw new Error(`Invalid allowTypeOnly in ${itemLabel}`);
    }
    if (entry.message !== undefined && typeof entry.message !== 'string') {
      throw new Error(`Invalid message in ${itemLabel}`);
    }
    return {
      from,
      ...(allow ? { allow } : {}),
      ...(disallow ? { disallow } : {}),
      ...(entry.dependencyKind
        ? {
            dependencyKind:
              entry.dependencyKind as BoundaryRuleConfig['dependencyKind'],
          }
        : {}),
      ...(entry.allowTypeOnly !== undefined
        ? { allowTypeOnly: entry.allowTypeOnly as boolean }
        : {}),
      ...(typeof entry.message === 'string' ? { message: entry.message } : {}),
    };
  });
}

function validateArchitectureConfig(
  raw: unknown,
  label: string,
): ArchitectureConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid configuration (${label}): expected object`);
  }
  assertNoUnknownKeys(raw, ARCHITECTURE_KEYS, label);
  const result: ArchitectureConfig = {};

  if (raw.preset !== undefined) {
    if (
      typeof raw.preset !== 'string' ||
      !ARCHITECTURE_PRESETS.includes(raw.preset as ArchitecturePreset)
    ) {
      throw new Error(
        `Invalid architecture preset "${String(raw.preset)}" in ${label}: expected one of ${ARCHITECTURE_PRESETS.join(', ')}`,
      );
    }
    result.preset = raw.preset as ArchitecturePreset;
  }

  if (raw.modules !== undefined) {
    if (!isPlainObject(raw.modules)) {
      throw new Error(
        `Invalid configuration (${label}.modules): expected object`,
      );
    }
    const modules: Record<string, ModuleDefinitionConfig> = {};
    for (const [name, def] of Object.entries(raw.modules)) {
      modules[name] = validateModuleDef(def, `${label}.modules["${name}"]`);
    }
    result.modules = modules;
  }

  if (raw.layers !== undefined) {
    if (!Array.isArray(raw.layers)) {
      throw new Error(
        `Invalid configuration (${label}.layers): expected array`,
      );
    }
    if (raw.layers.every((entry) => typeof entry === 'string')) {
      result.layers = [...(raw.layers as string[])];
    } else {
      result.layers = raw.layers.map((entry, idx) => {
        const itemLabel = `${label}.layers[${idx}]`;
        if (!isPlainObject(entry)) {
          throw new Error(`Invalid layer definition in ${itemLabel}`);
        }
        assertNoUnknownKeys(
          entry,
          new Set([
            'name',
            'pattern',
            'allow',
            'disallow',
            'allowSameLayer',
            'publicApi',
            'internal',
          ]),
          itemLabel,
        );
        const name = assertString(entry.name, `${itemLabel}.name`);
        const layer: LayerDefinitionConfig = { name };
        if (entry.pattern !== undefined) {
          layer.pattern = assertStringOrArray(
            entry.pattern,
            `${itemLabel}.pattern`,
          );
        }
        const allow = assertOptionalStringList(
          entry.allow,
          `${itemLabel}.allow`,
        );
        if (allow) layer.allow = allow;
        const disallow = assertOptionalStringList(
          entry.disallow,
          `${itemLabel}.disallow`,
        );
        if (disallow) layer.disallow = disallow;
        if (entry.allowSameLayer !== undefined) {
          if (typeof entry.allowSameLayer !== 'boolean') {
            throw new Error(`Invalid allowSameLayer in ${itemLabel}`);
          }
          layer.allowSameLayer = entry.allowSameLayer;
        }
        const publicApi = assertOptionalStringList(
          entry.publicApi,
          `${itemLabel}.publicApi`,
        );
        if (publicApi) layer.publicApi = publicApi;
        const internal = assertOptionalStringList(
          entry.internal,
          `${itemLabel}.internal`,
        );
        if (internal) layer.internal = internal;
        return layer;
      });
    }
  }

  if (raw.features !== undefined) {
    result.features = validateSliceGroup(raw.features, `${label}.features`);
  }
  if (raw.domains !== undefined) {
    result.domains = validateSliceGroup(raw.domains, `${label}.domains`);
  }
  const publicApi = assertOptionalStringList(
    raw.publicApi,
    `${label}.publicApi`,
  );
  if (publicApi) result.publicApi = publicApi;
  const internal = assertOptionalStringList(raw.internal, `${label}.internal`);
  if (internal) result.internal = internal;
  if (raw.boundaries !== undefined) {
    result.boundaries = validateBoundaries(
      raw.boundaries,
      `${label}.boundaries`,
    );
  }
  if (raw.naming !== undefined) {
    if (!isPlainObject(raw.naming)) {
      throw new Error(
        `Invalid configuration (${label}.naming): expected object`,
      );
    }
    assertNoUnknownKeys(
      raw.naming,
      new Set(['files', 'directories']),
      `${label}.naming`,
    );
    const naming: NamingConfig = {};
    if (raw.naming.files !== undefined) {
      naming.files = validateNamingRulesList(
        raw.naming.files,
        `${label}.naming.files`,
      );
    }
    if (raw.naming.directories !== undefined) {
      naming.directories = validateNamingRulesList(
        raw.naming.directories,
        `${label}.naming.directories`,
      );
    }
    result.naming = naming;
  }

  return result;
}

function validateRelativeWorkspacePath(raw: unknown, label: string): string {
  const value = assertString(raw, label).replaceAll('\\', '/');
  if (
    path.posix.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    value.split('/').some((part) => part === '..' || isSensitiveComponent(part))
  ) {
    throw new Error(
      `Invalid configuration (${label}): path must stay inside the workspace and not target sensitive paths`,
    );
  }
  return path.posix.normalize(value);
}

/** Runtime validation for data-only ArchWeave configuration objects. */
export function validateProjectConfig(
  raw: unknown,
  ruleLookup: RuleLookup = BUILTIN_RULE_MAP,
): ProjectConfig {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid configuration: expected a JSON object');
  }
  assertNoUnknownKeys(raw, TOP_LEVEL_KEYS, 'root');
  if (raw.schemaVersion !== 1) {
    throw new Error('Invalid configuration: expected schemaVersion: 1');
  }

  const config: ProjectConfig = { schemaVersion: 1 };
  const include = assertOptionalStringList(raw.include, 'include');
  if (include) config.include = include;
  const exclude = assertOptionalStringList(raw.exclude, 'exclude');
  if (exclude) config.exclude = exclude;
  if (raw.baseline !== undefined) {
    config.baseline = validateRelativeWorkspacePath(raw.baseline, 'baseline');
  }
  if (raw.architecture !== undefined) {
    config.architecture = validateArchitectureConfig(
      raw.architecture,
      'architecture',
    );
  }
  if (raw.rules !== undefined) {
    config.rules = validateRulesMap(raw.rules, 'rules', ruleLookup);
  }
  if (raw.overrides !== undefined) {
    if (!Array.isArray(raw.overrides)) {
      throw new Error('Invalid configuration (overrides): expected array');
    }
    config.overrides = raw.overrides.map((entry, idx) => {
      const label = `overrides[${idx}]`;
      if (!isPlainObject(entry)) {
        throw new Error(`Invalid override entry in ${label}`);
      }
      assertNoUnknownKeys(entry, new Set(['files', 'exclude', 'rules']), label);
      const files = assertStringOrArray(entry.files, `${label}.files`);
      const excludePatterns =
        entry.exclude !== undefined
          ? assertStringOrArray(entry.exclude, `${label}.exclude`)
          : undefined;
      const rules = validateRulesMap(entry.rules, `${label}.rules`, ruleLookup);
      return {
        files,
        ...(excludePatterns !== undefined ? { exclude: excludePatterns } : {}),
        rules,
      };
    });
  }
  if (raw.packages !== undefined) {
    if (!isPlainObject(raw.packages)) {
      throw new Error('Invalid configuration (packages): expected object');
    }
    const packages: Record<string, PackagePolicyConfig> = {};
    for (const [pkgKey, policyRaw] of Object.entries(raw.packages)) {
      const label = `packages["${pkgKey}"]`;
      if (!isPlainObject(policyRaw)) {
        throw new Error(`Invalid package policy in ${label}`);
      }
      assertNoUnknownKeys(policyRaw, new Set(['architecture', 'rules']), label);
      const policy: PackagePolicyConfig = {};
      if (policyRaw.architecture !== undefined) {
        policy.architecture = validateArchitectureConfig(
          policyRaw.architecture,
          `${label}.architecture`,
        );
      }
      if (policyRaw.rules !== undefined) {
        policy.rules = validateRulesMap(
          policyRaw.rules,
          `${label}.rules`,
          ruleLookup,
        );
      }
      packages[pkgKey] = policy;
    }
    config.packages = packages;
  }
  return config;
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort((a, b) =>
      a.localeCompare(b, 'en'),
    )) {
      if (value[key] !== undefined) out[key] = sortJsonValue(value[key]);
    }
    return out;
  }
  return value;
}

/** Deterministic digest of effective architecture and rule policies for baseline compatibility checks. */
export function computeConfigDigest(config?: ProjectConfig): string {
  const effective = config
    ? {
        schemaVersion: config.schemaVersion,
        include: config.include ?? [],
        exclude: config.exclude ?? [],
        architecture: config.architecture ?? {},
        rules: config.rules ?? {},
        overrides: config.overrides ?? [],
        packages: config.packages ?? {},
      }
    : { schemaVersion: 1 };
  return `cfg:${createHash('sha256')
    .update(JSON.stringify(sortJsonValue(effective)))
    .digest('hex')
    .slice(0, 24)}`;
}

export interface ReadProjectConfigOptions {
  configFile?: string;
  ruleRegistry?: RuleLookup;
}

/** A data-only config; no project code is loaded or executed. */
export async function readProjectConfig(
  directory: string,
  options: ReadProjectConfigOptions = {},
): Promise<ProjectConfig | undefined> {
  const root = realpathSync.native(directory);
  const configRel = options.configFile
    ? validateRelativeWorkspacePath(options.configFile, 'configFile')
    : CONFIG_FILE;
  const file = path.resolve(root, configRel);
  const rel = path.relative(root, file);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Configuration must stay within workspace root: ${file}`);
  }
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error(`Configuration must be a regular file: ${file}`);
    if (stat.size > MAX_CONFIG_BYTES)
      throw new Error(`Configuration exceeds 64 KiB: ${file}`);
    const actual = realpathSync.native(file);
    const actualRel = path.relative(root, actual);
    if (
      actualRel === '..' ||
      actualRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(actualRel) ||
      actualRel.split(path.sep).some(isSensitiveComponent)
    ) {
      throw new Error(`Configuration resolves outside workspace root: ${file}`);
    }
    let config: unknown;
    try {
      config = JSON.parse(await readFile(actual, 'utf8'));
    } catch (error) {
      throw new Error(
        `Invalid JSON in ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return validateProjectConfig(
      config,
      options.ruleRegistry ?? BUILTIN_RULE_MAP,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (options.configFile) {
        throw new Error(`Configuration file not found: ${file}`);
      }
      return undefined;
    }
    throw error;
  }
}

export interface InitializeProjectOptions {
  preset?: ArchitecturePreset;
  rules?: Record<string, RuleConfigEntry>;
}

/** Initialize a config only if none exists; never replace existing content. */
export async function initializeProject(
  directory: string,
  options: InitializeProjectOptions = {},
): Promise<string> {
  const root = realpathSync.native(directory);
  const file = path.join(root, CONFIG_FILE);
  const payload: ProjectConfig = { schemaVersion: 1 };
  if (options.preset) {
    payload.architecture = { preset: options.preset };
    const recommended = PRESET_DEFINITIONS[options.preset].recommendedRules;
    const mergedRules: Record<string, RuleConfigEntry> = {
      ...recommended,
      ...(options.rules ?? {}),
    };
    if (Object.keys(mergedRules).length > 0) {
      payload.rules = mergedRules;
    }
  } else if (options.rules && Object.keys(options.rules).length > 0) {
    payload.rules = options.rules;
  }
  validateProjectConfig(payload);
  await writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
  return file;
}
