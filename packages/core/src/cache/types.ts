import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type {
  AnalysisInput,
  AnalysisInputManifest,
} from '../input-tracking.js';
import { isSensitiveComponent } from '../discovery/source-files.js';
import type { FrameworkAdapterRegistry } from '../frameworks/registry.js';
import type { RuleRegistry } from '../rules/registry.js';
import { isPlainObject } from '../rules/schema.js';

export const CACHE_SCHEMA_VERSION = 1 as const;
export const CACHE_GRAPH_SCHEMA_VERSION = 1 as const;
export const CACHE_TRUST_MODEL = 'recompute-semantic-and-architecture' as const;

export const MAX_CACHE_METADATA_BYTES = 2 * 1024 * 1024;
export const MAX_CACHE_GENERATION_BYTES = 32 * 1024 * 1024;
export const MAX_CACHE_AGGREGATE_BYTES = 64 * 1024 * 1024;
export const MAX_CACHE_DIR_ENTRIES = 256;
export const MAX_CACHE_RETAINED_GENERATIONS = 5;
export const MAX_CACHE_RECORD_ARRAY_LENGTH = 200_000;

const corePackage = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version?: unknown };
if (typeof corePackage.version !== 'string' || !corePackage.version) {
  throw new Error('ArchWeave package version unavailable');
}

export const ARCHWEAVE_ANALYZER_VERSION = corePackage.version;
export const ARCHWEAVE_TYPESCRIPT_VERSION = ts.version;

const SHA256_RE = /^[a-f0-9]{64}$/;
const WORKSPACE_ID_RE = /^workspace:[a-f0-9]{64}$/;
const CONFIG_DIGEST_RE = /^cfg:[a-f0-9]{24}$/;
const GENERATION_FILE_RE = /^[a-f0-9]{64}\.json$/;

export interface CachePathDigest {
  readonly path: string;
  readonly digest: string;
}

export interface CacheSourceFingerprint {
  readonly path: string;
  readonly contentDigest: string;
  readonly size: number;
  readonly oversized: boolean;
}

export interface CacheDiscoveryRecord {
  readonly files: readonly string[];
  readonly candidateFiles: readonly string[];
  readonly ignoreInputs: readonly CachePathDigest[];
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface CacheWorkspaceRecord {
  readonly manifestInputs: readonly CachePathDigest[];
  readonly packageRoots: readonly string[];
  readonly workspaceDigest: string;
}

export interface CacheCompilerGroupMapping {
  readonly configFiles: readonly CachePathDigest[];
  readonly fileGroups: Readonly<Record<string, string>>;
}

export interface CacheAdapterCompatibility {
  readonly adapters: readonly string[];
  readonly rules: readonly string[];
}

export interface CacheGenerationSummary {
  readonly generationId: string;
  readonly file: string;
  readonly createdAt: string;
  readonly configFile: string;
  readonly configDigest: string;
  readonly complete: boolean;
  readonly fileCount: number;
  readonly sizeBytes: number;
}

export interface CacheMetadata {
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly analyzerVersion: string;
  readonly typescriptVersion: string;
  readonly graphSchemaVersion: 1;
  readonly latestGenerationId: string | null;
  readonly updatedAt: string;
  readonly generations: readonly CacheGenerationSummary[];
}

export interface CacheGenerationMetrics {
  readonly files: number;
  readonly candidateFiles: number;
  readonly packages: number;
  readonly dependencies: number;
  readonly symbols: number;
  readonly exports: number;
  readonly diagnostics: number;
  readonly violations: number;
}

export interface CacheGenerationPayload {
  readonly schemaVersion: 1;
  readonly generationId: string;
  readonly workspaceId: string;
  readonly analyzerVersion: string;
  readonly typescriptVersion: string;
  readonly graphSchemaVersion: 1;
  readonly createdAt: string;
  readonly configFile: string;
  readonly configDigest: string;
  readonly configPresent: boolean;
  readonly adapterCompatibility: CacheAdapterCompatibility;
  readonly complete: boolean;
  readonly metrics: CacheGenerationMetrics;
  readonly inputManifest: AnalysisInputManifest;
  readonly sourceFingerprints: readonly CacheSourceFingerprint[];
  readonly discovery: CacheDiscoveryRecord;
  readonly workspace: CacheWorkspaceRecord;
  readonly compilerGroups: CacheCompilerGroupMapping;
  readonly invalidationDependencies: readonly {
    readonly from: string;
    readonly to: string;
  }[];
}

export interface CacheGenerationRecord extends CacheGenerationPayload {
  /** Integrity checksum for corruption detection; never proof of authenticity. */
  readonly payloadDigest: string;
}

export type PersistentCacheStatus =
  | 'hit'
  | 'partial-hit'
  | 'miss'
  | 'incompatible'
  | 'corrupted'
  | 'unsafe'
  | 'unverified'
  | 'disabled';

export interface PersistentCacheReport {
  readonly enabled: boolean;
  readonly hit: boolean;
  readonly status: PersistentCacheStatus;
  readonly compatible: boolean;
  readonly cacheSizeBytes: number;
  readonly analysisGeneration: string | null;
  readonly reusedRecords: readonly string[];
  readonly invalidatedRecords: readonly string[];
  readonly recomputedRecords: readonly string[];
  readonly reusedInputCount: number;
  readonly invalidatedInputCount: number;
  readonly recomputedInputCount: number;
  readonly fallbackReasons: readonly string[];
  readonly analysisMode: 'full' | 'incremental' | 'reused';
  readonly trustModel: typeof CACHE_TRUST_MODEL;
}

export interface CacheClearResult {
  readonly root: string;
  readonly cacheDirectory: string;
  readonly existed: boolean;
  readonly cleared: boolean;
  readonly removedFiles: number;
  readonly removedBytes: number;
  readonly preserved: readonly string[];
}

export function computeWorkspaceId(canonicalRoot: string): string {
  return `workspace:${createHash('sha256').update(canonicalRoot).digest('hex')}`;
}

export function computeAdapterCompatibility(
  adapterRegistry?: FrameworkAdapterRegistry,
  ruleRegistry?: RuleRegistry,
): CacheAdapterCompatibility {
  const adapters = adapterRegistry ? [...adapterRegistry.ids()] : [];
  const rules = ruleRegistry
    ? ruleRegistry
        .list()
        .map((rule) => `${rule.id}:${rule.category}:${rule.defaultSeverity}`)
    : [];
  return {
    adapters: [...new Set(adapters)].sort((a, b) => a.localeCompare(b, 'en')),
    rules: [...new Set(rules)].sort((a, b) => a.localeCompare(b, 'en')),
  };
}

export function adapterCompatibilityFromIds(
  adapterIds: readonly string[],
  ruleIds: readonly string[],
): CacheAdapterCompatibility {
  return {
    adapters: [...new Set(adapterIds)].sort((a, b) => a.localeCompare(b, 'en')),
    rules: [...new Set(ruleIds)].sort((a, b) => a.localeCompare(b, 'en')),
  };
}

export function adapterCompatibilityMatches(
  expected: CacheAdapterCompatibility,
  actual: CacheAdapterCompatibility,
): boolean {
  if (
    expected.adapters.length !== actual.adapters.length ||
    expected.rules.length !== actual.rules.length
  ) {
    return false;
  }
  return (
    expected.adapters.every((id, index) => id === actual.adapters[index]) &&
    expected.rules.every((id, index) => id === actual.rules[index])
  );
}

export function isValidWorkspaceRelativePath(
  value: string,
  allowDot = false,
): boolean {
  if (!value || value.length > 2048 || value.includes('\0')) return false;
  if (value === '.') return allowDot;
  if (
    value.includes('\\') ||
    path.posix.isAbsolute(value) ||
    path.win32.isAbsolute(value)
  ) {
    return false;
  }
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized === '.' || normalized === '..') {
    return false;
  }
  const parts = value.split('/');
  if (
    parts.some(
      (part) =>
        !part || part === '.' || part === '..' || isSensitiveComponent(part),
    )
  ) {
    return false;
  }
  return true;
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`Unexpected cache field "${key}" in ${label}`);
    }
  }
}

function assertRelativePath(
  value: unknown,
  label: string,
  allowDot = false,
): string {
  if (
    typeof value !== 'string' ||
    !isValidWorkspaceRelativePath(value, allowDot)
  ) {
    throw new Error(`Invalid workspace-relative path in ${label}`);
  }
  return value;
}

function assertNonEmptyString(
  value: unknown,
  label: string,
  maxLength = 512,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength
  ) {
    throw new Error(`Invalid string in ${label}`);
  }
  return value;
}

function assertNonNegativeInt(
  value: unknown,
  label: string,
  max = 100_000_000,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > max
  ) {
    throw new Error(`Invalid integer in ${label}`);
  }
  return value;
}

function assertPathArray(
  value: unknown,
  label: string,
  allowDot = false,
): string[] {
  if (!Array.isArray(value) || value.length > MAX_CACHE_RECORD_ARRAY_LENGTH) {
    throw new Error(`Invalid array in ${label}`);
  }
  return value.map((entry, idx) =>
    assertRelativePath(entry, `${label}[${idx}]`, allowDot),
  );
}

function assertStringArray(
  value: unknown,
  label: string,
  maxLength = 1024,
  maxItems = 10_000,
): string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error(`Invalid string array in ${label}`);
  }
  return value.map((entry, idx) =>
    assertNonEmptyString(entry, `${label}[${idx}]`, maxLength),
  );
}

function validatePathDigestArray(
  value: unknown,
  label: string,
): CachePathDigest[] {
  if (!Array.isArray(value) || value.length > MAX_CACHE_RECORD_ARRAY_LENGTH) {
    throw new Error(`Invalid path digest list in ${label}`);
  }
  const allowed = new Set(['path', 'digest']);
  return value.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`Invalid path digest entry in ${label}[${idx}]`);
    }
    assertAllowedKeys(item, allowed, `${label}[${idx}]`);
    const entryPath = assertRelativePath(item.path, `${label}[${idx}].path`);
    const digest = assertNonEmptyString(
      item.digest,
      `${label}[${idx}].digest`,
      64,
    );
    if (!SHA256_RE.test(digest)) {
      throw new Error(`Invalid digest in ${label}[${idx}]`);
    }
    return { path: entryPath, digest };
  });
}

function validateInputManifest(raw: unknown): AnalysisInputManifest {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid cache inputManifest');
  }
  assertAllowedKeys(
    raw,
    new Set([
      'schemaVersion',
      'analysisGeneration',
      'discoveryFingerprint',
      'inputs',
      'discoveredFiles',
      'capabilities',
      'complete',
      'limitations',
    ]),
    'inputManifest',
  );
  if (raw.schemaVersion !== 1) {
    throw new Error('Unsupported cache inputManifest schemaVersion');
  }
  const analysisGeneration = assertNonEmptyString(
    raw.analysisGeneration,
    'inputManifest.analysisGeneration',
    64,
  );
  const discoveryFingerprint = assertNonEmptyString(
    raw.discoveryFingerprint,
    'inputManifest.discoveryFingerprint',
    64,
  );
  if (
    !SHA256_RE.test(analysisGeneration) ||
    !SHA256_RE.test(discoveryFingerprint)
  ) {
    throw new Error('Invalid digest in cache inputManifest');
  }
  if (
    !Array.isArray(raw.inputs) ||
    raw.inputs.length > MAX_CACHE_RECORD_ARRAY_LENGTH
  ) {
    throw new Error('Invalid inputs array in cache inputManifest');
  }
  const inputKeys = new Set([
    'path',
    'kind',
    'state',
    'fingerprint',
    'global',
    'owners',
  ]);
  const inputs: AnalysisInput[] = raw.inputs.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid input entry at index ${idx}`);
    }
    assertAllowedKeys(entry, inputKeys, `inputManifest.inputs[${idx}]`);
    const inputPath = assertRelativePath(
      entry.path,
      `inputManifest.inputs[${idx}].path`,
      true,
    );
    if (entry.kind !== 'content' && entry.kind !== 'probe') {
      throw new Error(`Invalid input kind at index ${idx}`);
    }
    if (entry.state !== 'present' && entry.state !== 'missing') {
      throw new Error(`Invalid input state at index ${idx}`);
    }
    let fingerprint: string | null;
    if (entry.state === 'missing') {
      if (entry.fingerprint !== null) {
        throw new Error(
          `Missing probe must have null fingerprint at index ${idx}`,
        );
      }
      fingerprint = null;
    } else {
      if (
        typeof entry.fingerprint !== 'string' ||
        !SHA256_RE.test(entry.fingerprint)
      ) {
        throw new Error(
          `Present input must have SHA-256 fingerprint at index ${idx}`,
        );
      }
      fingerprint = entry.fingerprint;
    }
    if (typeof entry.global !== 'boolean') {
      throw new Error(`Invalid global flag at index ${idx}`);
    }
    const owners = assertPathArray(
      entry.owners,
      `inputManifest.inputs[${idx}].owners`,
    );
    return {
      path: inputPath,
      kind: entry.kind,
      state: entry.state,
      fingerprint,
      global: entry.global,
      owners,
    };
  });
  const discoveredFiles = assertPathArray(
    raw.discoveredFiles,
    'inputManifest.discoveredFiles',
  );
  if (!isPlainObject(raw.capabilities)) {
    throw new Error('Invalid capabilities in cache inputManifest');
  }
  assertAllowedKeys(
    raw.capabilities,
    new Set(['syntaxReuseOnly', 'semanticReuse']),
    'inputManifest.capabilities',
  );
  if (
    raw.capabilities.syntaxReuseOnly !== true ||
    raw.capabilities.semanticReuse !== false
  ) {
    throw new Error('Invalid capabilities flags in cache inputManifest');
  }
  if (raw.complete !== false) {
    throw new Error('Cache inputManifest.complete must remain false');
  }
  const limitations = assertStringArray(
    raw.limitations,
    'inputManifest.limitations',
    512,
    64,
  );
  return {
    schemaVersion: 1,
    analysisGeneration,
    discoveryFingerprint,
    inputs,
    discoveredFiles,
    capabilities: { syntaxReuseOnly: true, semanticReuse: false },
    complete: false,
    limitations,
  };
}

export function canonicalGenerationPayload(
  payload: CacheGenerationPayload,
): CacheGenerationPayload {
  return {
    schemaVersion: 1,
    generationId: payload.generationId,
    workspaceId: payload.workspaceId,
    analyzerVersion: payload.analyzerVersion,
    typescriptVersion: payload.typescriptVersion,
    graphSchemaVersion: 1,
    createdAt: payload.createdAt,
    configFile: payload.configFile,
    configDigest: payload.configDigest,
    configPresent: payload.configPresent,
    adapterCompatibility: {
      adapters: [...payload.adapterCompatibility.adapters],
      rules: [...payload.adapterCompatibility.rules],
    },
    complete: payload.complete,
    metrics: {
      files: payload.metrics.files,
      candidateFiles: payload.metrics.candidateFiles,
      packages: payload.metrics.packages,
      dependencies: payload.metrics.dependencies,
      symbols: payload.metrics.symbols,
      exports: payload.metrics.exports,
      diagnostics: payload.metrics.diagnostics,
      violations: payload.metrics.violations,
    },
    inputManifest: payload.inputManifest,
    sourceFingerprints: payload.sourceFingerprints,
    discovery: {
      files: payload.discovery.files,
      candidateFiles: payload.discovery.candidateFiles,
      ignoreInputs: payload.discovery.ignoreInputs,
      include: payload.discovery.include,
      exclude: payload.discovery.exclude,
    },
    workspace: {
      manifestInputs: payload.workspace.manifestInputs,
      packageRoots: payload.workspace.packageRoots,
      workspaceDigest: payload.workspace.workspaceDigest,
    },
    compilerGroups: {
      configFiles: payload.compilerGroups.configFiles,
      fileGroups: Object.fromEntries(
        Object.entries(payload.compilerGroups.fileGroups).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      ),
    },
    invalidationDependencies: payload.invalidationDependencies,
  };
}

export function computeCacheGenerationPayloadDigest(
  payload: CacheGenerationPayload,
): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalGenerationPayload(payload)))
    .digest('hex');
}

export function validateCacheMetadata(raw: unknown): CacheMetadata {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid cache metadata: expected JSON object');
  }
  assertAllowedKeys(
    raw,
    new Set([
      'schemaVersion',
      'workspaceId',
      'analyzerVersion',
      'typescriptVersion',
      'graphSchemaVersion',
      'latestGenerationId',
      'updatedAt',
      'generations',
    ]),
    'metadata',
  );
  if (raw.schemaVersion !== CACHE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported cache schemaVersion "${String(raw.schemaVersion)}"`,
    );
  }
  if (raw.graphSchemaVersion !== CACHE_GRAPH_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported graphSchemaVersion "${String(raw.graphSchemaVersion)}"`,
    );
  }
  const workspaceId = assertNonEmptyString(
    raw.workspaceId,
    'metadata.workspaceId',
    100,
  );
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new Error('Invalid workspaceId in cache metadata');
  }
  const analyzerVersion = assertNonEmptyString(
    raw.analyzerVersion,
    'metadata.analyzerVersion',
    100,
  );
  const typescriptVersion = assertNonEmptyString(
    raw.typescriptVersion,
    'metadata.typescriptVersion',
    100,
  );
  let latestGenerationId: string | null = null;
  if (raw.latestGenerationId !== null) {
    if (
      typeof raw.latestGenerationId !== 'string' ||
      !SHA256_RE.test(raw.latestGenerationId)
    ) {
      throw new Error('Invalid latestGenerationId in cache metadata');
    }
    latestGenerationId = raw.latestGenerationId;
  }
  const updatedAt = assertNonEmptyString(
    raw.updatedAt,
    'metadata.updatedAt',
    64,
  );
  if (!Array.isArray(raw.generations) || raw.generations.length > 64) {
    throw new Error('Invalid generations array in cache metadata');
  }
  const summaryKeys = new Set([
    'generationId',
    'file',
    'createdAt',
    'configFile',
    'configDigest',
    'complete',
    'fileCount',
    'sizeBytes',
  ]);
  const generations: CacheGenerationSummary[] = raw.generations.map(
    (entry, idx) => {
      if (!isPlainObject(entry)) {
        throw new Error(`Invalid generation summary at index ${idx}`);
      }
      assertAllowedKeys(entry, summaryKeys, `metadata.generations[${idx}]`);
      const generationId = assertNonEmptyString(
        entry.generationId,
        `metadata.generations[${idx}].generationId`,
        64,
      );
      if (!SHA256_RE.test(generationId)) {
        throw new Error(`Invalid generationId at index ${idx}`);
      }
      const file = assertNonEmptyString(
        entry.file,
        `metadata.generations[${idx}].file`,
        80,
      );
      if (!GENERATION_FILE_RE.test(file) || file !== `${generationId}.json`) {
        throw new Error(`Invalid generation filename at index ${idx}`);
      }
      const createdAt = assertNonEmptyString(
        entry.createdAt,
        `metadata.generations[${idx}].createdAt`,
        64,
      );
      const configFile = assertRelativePath(
        entry.configFile,
        `metadata.generations[${idx}].configFile`,
      );
      const configDigest = assertNonEmptyString(
        entry.configDigest,
        `metadata.generations[${idx}].configDigest`,
        64,
      );
      if (!CONFIG_DIGEST_RE.test(configDigest)) {
        throw new Error(`Invalid configDigest at index ${idx}`);
      }
      if (typeof entry.complete !== 'boolean') {
        throw new Error(`Invalid complete flag at index ${idx}`);
      }
      const fileCount = assertNonNegativeInt(
        entry.fileCount,
        `metadata.generations[${idx}].fileCount`,
        MAX_CACHE_RECORD_ARRAY_LENGTH,
      );
      const sizeBytes = assertNonNegativeInt(
        entry.sizeBytes,
        `metadata.generations[${idx}].sizeBytes`,
        MAX_CACHE_GENERATION_BYTES,
      );
      return {
        generationId,
        file,
        createdAt,
        configFile,
        configDigest,
        complete: entry.complete,
        fileCount,
        sizeBytes,
      };
    },
  );
  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    workspaceId,
    analyzerVersion,
    typescriptVersion,
    graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
    latestGenerationId,
    updatedAt,
    generations,
  };
}

export function validateCacheGenerationRecord(
  raw: unknown,
): CacheGenerationRecord {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid cache generation record: expected JSON object');
  }
  assertAllowedKeys(
    raw,
    new Set([
      'schemaVersion',
      'generationId',
      'payloadDigest',
      'workspaceId',
      'analyzerVersion',
      'typescriptVersion',
      'graphSchemaVersion',
      'createdAt',
      'configFile',
      'configDigest',
      'configPresent',
      'adapterCompatibility',
      'complete',
      'metrics',
      'inputManifest',
      'sourceFingerprints',
      'discovery',
      'workspace',
      'compilerGroups',
      'invalidationDependencies',
    ]),
    'generation',
  );
  if (raw.schemaVersion !== CACHE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported cache generation schemaVersion "${String(raw.schemaVersion)}"`,
    );
  }
  if (raw.graphSchemaVersion !== CACHE_GRAPH_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported cache generation graphSchemaVersion "${String(raw.graphSchemaVersion)}"`,
    );
  }
  const generationId = assertNonEmptyString(
    raw.generationId,
    'generation.generationId',
    64,
  );
  const payloadDigest = assertNonEmptyString(
    raw.payloadDigest,
    'generation.payloadDigest',
    64,
  );
  if (!SHA256_RE.test(generationId) || !SHA256_RE.test(payloadDigest)) {
    throw new Error('Invalid generationId or payloadDigest');
  }
  const workspaceId = assertNonEmptyString(
    raw.workspaceId,
    'generation.workspaceId',
    100,
  );
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    throw new Error('Invalid workspaceId in generation');
  }
  const analyzerVersion = assertNonEmptyString(
    raw.analyzerVersion,
    'generation.analyzerVersion',
    100,
  );
  const typescriptVersion = assertNonEmptyString(
    raw.typescriptVersion,
    'generation.typescriptVersion',
    100,
  );
  const createdAt = assertNonEmptyString(
    raw.createdAt,
    'generation.createdAt',
    64,
  );
  const configFile = assertRelativePath(
    raw.configFile,
    'generation.configFile',
  );
  const configDigest = assertNonEmptyString(
    raw.configDigest,
    'generation.configDigest',
    64,
  );
  if (!CONFIG_DIGEST_RE.test(configDigest)) {
    throw new Error('Invalid configDigest in generation');
  }
  if (
    typeof raw.configPresent !== 'boolean' ||
    typeof raw.complete !== 'boolean'
  ) {
    throw new Error('Invalid boolean flags in generation');
  }
  if (!isPlainObject(raw.adapterCompatibility)) {
    throw new Error('Invalid adapterCompatibility in generation');
  }
  assertAllowedKeys(
    raw.adapterCompatibility,
    new Set(['adapters', 'rules']),
    'generation.adapterCompatibility',
  );
  const adapterCompatibility = adapterCompatibilityFromIds(
    assertStringArray(
      raw.adapterCompatibility.adapters,
      'generation.adapterCompatibility.adapters',
      128,
      256,
    ),
    assertStringArray(
      raw.adapterCompatibility.rules,
      'generation.adapterCompatibility.rules',
      128,
      1024,
    ),
  );
  if (!isPlainObject(raw.metrics)) {
    throw new Error('Invalid metrics in generation');
  }
  assertAllowedKeys(
    raw.metrics,
    new Set([
      'files',
      'candidateFiles',
      'packages',
      'dependencies',
      'symbols',
      'exports',
      'diagnostics',
      'violations',
    ]),
    'generation.metrics',
  );
  const metrics: CacheGenerationMetrics = {
    files: assertNonNegativeInt(raw.metrics.files, 'metrics.files'),
    candidateFiles: assertNonNegativeInt(
      raw.metrics.candidateFiles,
      'metrics.candidateFiles',
    ),
    packages: assertNonNegativeInt(raw.metrics.packages, 'metrics.packages'),
    dependencies: assertNonNegativeInt(
      raw.metrics.dependencies,
      'metrics.dependencies',
    ),
    symbols: assertNonNegativeInt(raw.metrics.symbols, 'metrics.symbols'),
    exports: assertNonNegativeInt(raw.metrics.exports, 'metrics.exports'),
    diagnostics: assertNonNegativeInt(
      raw.metrics.diagnostics,
      'metrics.diagnostics',
    ),
    violations: assertNonNegativeInt(
      raw.metrics.violations,
      'metrics.violations',
    ),
  };
  const inputManifest = validateInputManifest(raw.inputManifest);
  if (inputManifest.analysisGeneration !== generationId) {
    throw new Error('Cache generationId mismatch with inputManifest');
  }

  if (
    !Array.isArray(raw.sourceFingerprints) ||
    raw.sourceFingerprints.length > MAX_CACHE_RECORD_ARRAY_LENGTH
  ) {
    throw new Error('Invalid sourceFingerprints in generation');
  }
  const fpKeys = new Set(['path', 'contentDigest', 'size', 'oversized']);
  const sourceFingerprints: CacheSourceFingerprint[] =
    raw.sourceFingerprints.map((entry, idx) => {
      if (!isPlainObject(entry)) {
        throw new Error(`Invalid sourceFingerprint at index ${idx}`);
      }
      assertAllowedKeys(entry, fpKeys, `sourceFingerprints[${idx}]`);
      const filePath = assertRelativePath(
        entry.path,
        `sourceFingerprints[${idx}].path`,
      );
      const contentDigest = assertNonEmptyString(
        entry.contentDigest,
        `sourceFingerprints[${idx}].contentDigest`,
        64,
      );
      if (!SHA256_RE.test(contentDigest)) {
        throw new Error(`Invalid contentDigest at index ${idx}`);
      }
      const size = assertNonNegativeInt(
        entry.size,
        `sourceFingerprints[${idx}].size`,
        1_000_000_000,
      );
      if (typeof entry.oversized !== 'boolean') {
        throw new Error(`Invalid oversized flag at index ${idx}`);
      }
      return {
        path: filePath,
        contentDigest,
        size,
        oversized: entry.oversized,
      };
    });

  if (!isPlainObject(raw.discovery)) {
    throw new Error('Invalid discovery in generation');
  }
  assertAllowedKeys(
    raw.discovery,
    new Set(['files', 'candidateFiles', 'ignoreInputs', 'include', 'exclude']),
    'generation.discovery',
  );
  const discovery: CacheDiscoveryRecord = {
    files: assertPathArray(raw.discovery.files, 'discovery.files'),
    candidateFiles: assertPathArray(
      raw.discovery.candidateFiles,
      'discovery.candidateFiles',
    ),
    ignoreInputs: validatePathDigestArray(
      raw.discovery.ignoreInputs,
      'discovery.ignoreInputs',
    ),
    include: assertStringArray(
      raw.discovery.include,
      'discovery.include',
      512,
      1024,
    ),
    exclude: assertStringArray(
      raw.discovery.exclude,
      'discovery.exclude',
      512,
      1024,
    ),
  };

  if (!isPlainObject(raw.workspace)) {
    throw new Error('Invalid workspace in generation');
  }
  assertAllowedKeys(
    raw.workspace,
    new Set(['manifestInputs', 'packageRoots', 'workspaceDigest']),
    'generation.workspace',
  );
  const workspaceDigest = assertNonEmptyString(
    raw.workspace.workspaceDigest,
    'workspace.workspaceDigest',
    64,
  );
  if (!SHA256_RE.test(workspaceDigest)) {
    throw new Error('Invalid workspaceDigest in generation');
  }
  const workspace: CacheWorkspaceRecord = {
    manifestInputs: validatePathDigestArray(
      raw.workspace.manifestInputs,
      'workspace.manifestInputs',
    ),
    packageRoots: assertPathArray(
      raw.workspace.packageRoots,
      'workspace.packageRoots',
      true,
    ),
    workspaceDigest,
  };

  if (!isPlainObject(raw.compilerGroups)) {
    throw new Error('Invalid compilerGroups in generation');
  }
  assertAllowedKeys(
    raw.compilerGroups,
    new Set(['configFiles', 'fileGroups']),
    'generation.compilerGroups',
  );
  if (!isPlainObject(raw.compilerGroups.fileGroups)) {
    throw new Error('Invalid fileGroups in generation.compilerGroups');
  }
  const fileGroupEntries = Object.entries(raw.compilerGroups.fileGroups);
  if (fileGroupEntries.length > MAX_CACHE_RECORD_ARRAY_LENGTH) {
    throw new Error('Too many fileGroups entries in generation');
  }
  const fileGroups: Record<string, string> = {};
  for (const [filePath, groupPath] of fileGroupEntries) {
    assertRelativePath(filePath, 'compilerGroups.fileGroups key');
    const verifiedGroup =
      groupPath === ''
        ? ''
        : assertRelativePath(groupPath, 'compilerGroups.fileGroups value');
    fileGroups[filePath] = verifiedGroup;
  }
  const compilerGroups: CacheCompilerGroupMapping = {
    configFiles: validatePathDigestArray(
      raw.compilerGroups.configFiles,
      'compilerGroups.configFiles',
    ),
    fileGroups,
  };

  if (
    !Array.isArray(raw.invalidationDependencies) ||
    raw.invalidationDependencies.length > MAX_CACHE_RECORD_ARRAY_LENGTH * 4
  ) {
    throw new Error('Invalid invalidationDependencies in generation');
  }
  const depKeys = new Set(['from', 'to']);
  const invalidationDependencies = raw.invalidationDependencies.map(
    (entry, idx) => {
      if (!isPlainObject(entry)) {
        throw new Error(`Invalid invalidationDependency at index ${idx}`);
      }
      assertAllowedKeys(entry, depKeys, `invalidationDependencies[${idx}]`);
      return {
        from: assertRelativePath(
          entry.from,
          `invalidationDependencies[${idx}].from`,
          true,
        ),
        to: assertRelativePath(
          entry.to,
          `invalidationDependencies[${idx}].to`,
          true,
        ),
      };
    },
  );

  const payload = canonicalGenerationPayload({
    schemaVersion: CACHE_SCHEMA_VERSION,
    generationId,
    workspaceId,
    analyzerVersion,
    typescriptVersion,
    graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
    createdAt,
    configFile,
    configDigest,
    configPresent: raw.configPresent,
    adapterCompatibility,
    complete: raw.complete,
    metrics,
    inputManifest,
    sourceFingerprints,
    discovery,
    workspace,
    compilerGroups,
    invalidationDependencies,
  });

  if (computeCacheGenerationPayloadDigest(payload) !== payloadDigest) {
    throw new Error('Cache generation integrity check failed');
  }

  return { ...payload, payloadDigest };
}
