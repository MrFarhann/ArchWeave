import path from 'node:path';
import picomatch from 'picomatch';
import type { ProjectAnalysis } from '../analysis-types.js';
import type { ArchitecturePreset } from '../architecture/types.js';
import {
  computeConfigDigest,
  CONFIG_FILE,
  readProjectConfig,
  type ProjectConfig,
} from '../config/index.js';
import {
  collectActiveDiscoveryFromSnapshot,
  slash,
  verifyCachedDiscoveryFromSnapshot,
  type DiscoveryOptions,
} from '../discovery/source-files.js';
import type { FrameworkAdapterRegistry } from '../frameworks/registry.js';
import { planInvalidation, type IndexedInput } from '../indexing/index.js';
import {
  verifyPersistedManifestInputs,
  type AnalysisInputManifest,
} from '../input-tracking.js';
import {
  createDefaultRuleRegistry,
  type RuleRegistry,
} from '../rules/registry.js';
import {
  computeWorkspaceDigest,
  discoverWorkspaceFromKnownDirectories,
  type Workspace,
} from '../workspace/index.js';
import type { DiscoveryFingerprint } from './fingerprint.js';
import {
  fingerprintWorkspace,
  stripTransientFingerprintTexts,
} from './fingerprint.js';
import {
  inspectCacheStorageInventory,
  loadPersistentCache,
  resolveCacheLayout,
  UnsafeCachePathError,
  type CacheLoadResult,
  type CachePathLayout,
} from './storage.js';
import {
  ARCHWEAVE_ANALYZER_VERSION,
  ARCHWEAVE_TYPESCRIPT_VERSION,
  CACHE_GRAPH_SCHEMA_VERSION,
  CACHE_SCHEMA_VERSION,
  CACHE_TRUST_MODEL,
  MAX_CACHE_AGGREGATE_BYTES,
  MAX_CACHE_DIR_ENTRIES,
  MAX_CACHE_GENERATION_BYTES,
  MAX_CACHE_METADATA_BYTES,
  MAX_CACHE_RETAINED_GENERATIONS,
  computeAdapterCompatibility,
  computeWorkspaceId,
  type CacheAdapterCompatibility,
  type CacheGenerationMetrics,
  type CacheGenerationPayload,
  type CacheGenerationSummary,
  type CachePathDigest,
  type CacheSourceFingerprint,
  type PersistentCacheReport,
  type PersistentCacheStatus,
} from './types.js';

const WORKSPACE_MANIFEST_NAMES = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'tsconfig.build.json',
]);

const COMPILER_CONFIG_NAMES = new Set(['tsconfig.json', 'jsconfig.json']);

function samePathDigests(
  a: readonly CachePathDigest[],
  b: readonly CachePathDigest[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.path === b[index]?.path && entry.digest === b[index]?.digest,
    )
  );
}

function collectManifestInputs(
  snapshot: DiscoveryFingerprint,
): CachePathDigest[] {
  const results: CachePathDigest[] = [];
  for (const [rel, meta] of snapshot.metadata) {
    if (meta.kind !== 'file' || !meta.contentDigest) continue;
    const base = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
    if (WORKSPACE_MANIFEST_NAMES.has(base)) {
      results.push({ path: rel, digest: meta.contentDigest });
    }
  }
  return results.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

function collectCompilerConfigInputs(
  snapshot: DiscoveryFingerprint,
): CachePathDigest[] {
  const results: CachePathDigest[] = [];
  for (const [rel, meta] of snapshot.metadata) {
    if (meta.kind !== 'file' || !meta.contentDigest) continue;
    const base = rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
    if (COMPILER_CONFIG_NAMES.has(base)) {
      results.push({ path: rel, digest: meta.contentDigest });
    }
  }
  return results.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

function nearestCompilerConfig(
  file: string,
  configSet: ReadonlySet<string>,
): string {
  let dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  while (true) {
    for (const candidateName of ['tsconfig.json', 'jsconfig.json']) {
      const candidate = dir ? `${dir}/${candidateName}` : candidateName;
      if (configSet.has(candidate)) return candidate;
    }
    if (dir === '') break;
    dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
  }
  return '';
}

export interface VerifiedCachePlan {
  readonly loadResult: CacheLoadResult;
  readonly cacheStatus: PersistentCacheStatus;
  readonly cacheHit: boolean;
  readonly compatible: boolean;
  readonly reusedRecords: string[];
  readonly invalidatedRecords: string[];
  readonly recomputedRecords: string[];
  readonly reusedInputCount: number;
  readonly invalidatedInputCount: number;
  readonly recomputedInputCount: number;
  readonly fallbackReasons: string[];
  readonly verifiedDiscovery?: {
    readonly root: string;
    readonly files: string[];
    readonly candidateFiles: string[];
  };
  readonly verifiedWorkspace?: Workspace;
  readonly verifiedCompilerConfigs?: ReadonlyMap<string, string>;
  readonly preverifiedFiles?: ReadonlyMap<
    string,
    { actualPath: string; text: string; trackerDigest: string; size: number }
  >;
}

export async function verifyAndPlanCacheReuse(options: {
  readonly root: string;
  readonly loadResult: CacheLoadResult;
  readonly snapshot: DiscoveryFingerprint | undefined;
  readonly config: ProjectConfig | undefined;
}): Promise<VerifiedCachePlan> {
  const { root, loadResult, snapshot, config } = options;
  const allSemanticAndArchRecords = [
    'parsed-syntax',
    'module-resolutions',
    'semantic-references',
    'graph-relationships',
    'architecture-classifications',
    'rule-evaluations',
  ];

  if (loadResult.state !== 'loaded') {
    const totalInputs = snapshot
      ? [...snapshot.metadata.values()].filter((m) => m.kind === 'file').length
      : 0;
    return {
      loadResult,
      cacheStatus: loadResult.state,
      cacheHit: false,
      compatible: false,
      reusedRecords: [],
      invalidatedRecords: [],
      recomputedRecords: [
        'discovery-inventory',
        'workspace-layout',
        'compiler-config-mapping',
        'input-manifest',
        'source-fingerprints',
        ...allSemanticAndArchRecords,
      ],
      reusedInputCount: 0,
      invalidatedInputCount: 0,
      recomputedInputCount: totalInputs,
      fallbackReasons: [...loadResult.fallbackReasons],
    };
  }

  const record = loadResult.record;
  if (!snapshot) {
    return {
      loadResult,
      cacheStatus: 'unverified',
      cacheHit: false,
      compatible: true,
      reusedRecords: [],
      invalidatedRecords: ['discovery-inventory', 'source-fingerprints'],
      recomputedRecords: [
        'discovery-inventory',
        'workspace-layout',
        'compiler-config-mapping',
        'input-manifest',
        'source-fingerprints',
        ...allSemanticAndArchRecords,
      ],
      reusedInputCount: 0,
      invalidatedInputCount: record.sourceFingerprints.length,
      recomputedInputCount: record.sourceFingerprints.length,
      fallbackReasons: ['Live workspace fingerprint verification unavailable'],
    };
  }

  const reusedRecords: string[] = [
    'workspace-identity',
    'config-fingerprint',
    'adapter-compatibility',
  ];
  const invalidatedRecords: string[] = [];
  const recomputedRecords: string[] = [];
  const fallbackReasons: string[] = [];

  // 1. Independently verify discovery inventory (if complete)
  const discoveryOptions: DiscoveryOptions =
    config?.include || config?.exclude
      ? { include: config.include, exclude: config.exclude }
      : {};
  let verifiedDiscovery:
    | { root: string; files: string[]; candidateFiles: string[] }
    | undefined;
  if (record.complete) {
    const discoveryCheck = verifyCachedDiscoveryFromSnapshot(
      {
        root: snapshot.root,
        entries: snapshot.metadata,
        gitignores: snapshot.gitignores,
      },
      record.discovery,
      discoveryOptions,
    );
    if (discoveryCheck.verified) {
      verifiedDiscovery = {
        root: snapshot.root,
        files: discoveryCheck.files,
        candidateFiles: discoveryCheck.candidateFiles,
      };
      reusedRecords.push('discovery-inventory');
    } else {
      invalidatedRecords.push('discovery-inventory');
      recomputedRecords.push('discovery-inventory');
      fallbackReasons.push('Discovered file list or ignore rules changed');
    }
  } else {
    invalidatedRecords.push('discovery-inventory');
    recomputedRecords.push('discovery-inventory');
    fallbackReasons.push('Previous cached analysis was incomplete');
  }

  // 2. Independently verify workspace package layout
  let verifiedWorkspace: Workspace | undefined;
  const currentManifestInputs = collectManifestInputs(snapshot);
  if (samePathDigests(currentManifestInputs, record.workspace.manifestInputs)) {
    try {
      const preloadedTexts = new Map<string, string>();
      for (const [absPath, entry] of snapshot.texts) {
        preloadedTexts.set(absPath, entry.text);
      }
      const ws = await discoverWorkspaceFromKnownDirectories(
        root,
        snapshot.directories,
        preloadedTexts,
      );
      const currentPackageRoots = ws.packages
        .map((pkg) => pkg.relativePath)
        .sort();
      const cachedPackageRoots = [...record.workspace.packageRoots].sort();
      if (
        computeWorkspaceDigest(ws) === record.workspace.workspaceDigest &&
        currentPackageRoots.length === cachedPackageRoots.length &&
        currentPackageRoots.every((item, i) => item === cachedPackageRoots[i])
      ) {
        verifiedWorkspace = ws;
        reusedRecords.push('workspace-layout');
      } else {
        invalidatedRecords.push('workspace-layout');
        recomputedRecords.push('workspace-layout');
        fallbackReasons.push(
          'Workspace package structure verification mismatch',
        );
      }
    } catch {
      invalidatedRecords.push('workspace-layout');
      recomputedRecords.push('workspace-layout');
      fallbackReasons.push('Workspace manifest verification failed');
    }
  } else {
    invalidatedRecords.push('workspace-layout');
    recomputedRecords.push('workspace-layout');
    fallbackReasons.push('Workspace manifests or tsconfig layouts changed');
  }

  // 3. Independently verify compiler config group mapping
  let verifiedCompilerConfigs: ReadonlyMap<string, string> | undefined;
  const currentCompilerConfigs = collectCompilerConfigInputs(snapshot);
  if (
    verifiedDiscovery &&
    samePathDigests(currentCompilerConfigs, record.compilerGroups.configFiles)
  ) {
    const configSet = new Set(
      record.compilerGroups.configFiles.map((item) => item.path),
    );
    const mapping = new Map<string, string>();
    let mappingValid = true;
    for (const file of verifiedDiscovery.files) {
      const cachedGroup = record.compilerGroups.fileGroups[file];
      const expectedGroup = nearestCompilerConfig(file, configSet);
      if (cachedGroup !== expectedGroup) {
        mappingValid = false;
        break;
      }
      mapping.set(file, expectedGroup);
    }
    if (mappingValid) {
      verifiedCompilerConfigs = mapping;
      reusedRecords.push('compiler-config-mapping');
    } else {
      invalidatedRecords.push('compiler-config-mapping');
      recomputedRecords.push('compiler-config-mapping');
      fallbackReasons.push('Compiler configuration mapping changed');
    }
  } else {
    invalidatedRecords.push('compiler-config-mapping');
    recomputedRecords.push('compiler-config-mapping');
    if (
      !samePathDigests(
        currentCompilerConfigs,
        record.compilerGroups.configFiles,
      )
    ) {
      fallbackReasons.push('Compiler configuration files changed');
    }
  }

  // 4. Verify tracked input manifest & source fingerprints across processes
  const manifestCheck = verifyPersistedManifestInputs(
    root,
    record.inputManifest.inputs,
    snapshot,
  );
  const previousMap = new Map<string, string | null>();
  for (const fp of record.sourceFingerprints) {
    previousMap.set(fp.path, fp.contentDigest);
  }
  for (const input of record.inputManifest.inputs) {
    const tracked = JSON.stringify([
      input.kind,
      input.state,
      input.fingerprint,
    ]);
    previousMap.set(
      input.path,
      JSON.stringify([previousMap.get(input.path) ?? null, tracked]),
    );
  }

  const currentMap = new Map<string, string | null>();
  const activeCandidateFiles = verifiedDiscovery
    ? new Set(verifiedDiscovery.candidateFiles)
    : undefined;
  const excludeMatchers = config?.exclude?.length
    ? config.exclude.map((pattern) =>
        picomatch(pattern.replace(/^\.\//, ''), { dot: true }),
      )
    : undefined;
  const isExcluded = (rel: string): boolean => {
    if (!excludeMatchers?.length) return false;
    if (excludeMatchers.some((match) => match(rel))) return true;
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (excludeMatchers.some((match) => match(dir) || match(`${dir}/`))) {
        return true;
      }
    }
    return false;
  };
  const activeExtraPaths = new Set([
    ...currentManifestInputs.map((m) => m.path),
    ...snapshot.gitignores.keys(),
  ]);
  for (const [rel, meta] of snapshot.metadata) {
    if (meta.kind !== 'file' || !meta.contentDigest) continue;
    if (
      activeCandidateFiles &&
      !activeCandidateFiles.has(rel) &&
      !activeExtraPaths.has(rel) &&
      rel !== record.configFile
    ) {
      continue;
    }
    if (!activeCandidateFiles) {
      if (isExcluded(rel)) continue;
      if (!previousMap.has(rel) && !activeExtraPaths.has(rel)) {
        const base = rel.includes('/')
          ? rel.slice(rel.lastIndexOf('/') + 1)
          : rel;
        if (!/\.(?:[cm]?[jt]sx?|vue)$/i.test(base)) continue;
      }
    }
    currentMap.set(rel, meta.contentDigest);
  }
  for (const liveInput of manifestCheck.liveInputs) {
    currentMap.set(
      liveInput.path,
      JSON.stringify([
        currentMap.get(liveInput.path) ?? null,
        liveInput.digest,
      ]),
    );
  }

  const previousIndexed: IndexedInput[] = [...previousMap].map(
    ([filePath, digest]) => ({ path: filePath, digest }),
  );
  const currentIndexed: IndexedInput[] = [...currentMap].map(
    ([filePath, digest]) => ({ path: filePath, digest }),
  );

  const plan = planInvalidation({
    previous: previousIndexed,
    current: currentIndexed,
    dependencies: record.invalidationDependencies,
    complete: true,
  });

  const totalInputs = Math.max(previousIndexed.length, currentIndexed.length);
  const invalidatedSet = new Set([
    ...plan.invalidated,
    ...manifestCheck.changedPaths,
  ]);
  const invalidatedInputCount = invalidatedSet.size;
  const reusedInputCount = Math.max(
    0,
    previousIndexed.length - invalidatedInputCount,
  );
  const recomputedInputCount = currentIndexed.length;

  if (manifestCheck.valid && invalidatedInputCount === 0) {
    reusedRecords.push('input-manifest', 'source-fingerprints');
  } else {
    if (!manifestCheck.valid) {
      invalidatedRecords.push('input-manifest');
      recomputedRecords.push('input-manifest');
      fallbackReasons.push(
        'Tracked compiler or resolution probe inputs changed',
      );
    } else {
      reusedRecords.push('input-manifest');
    }
    if (plan.added.length || plan.removed.length || plan.changed.length) {
      invalidatedRecords.push('source-fingerprints');
      recomputedRecords.push('source-fingerprints');
      if (plan.added.length || plan.removed.length) {
        fallbackReasons.push('Source or configuration inputs added or removed');
      } else {
        fallbackReasons.push('Source inputs modified since cached generation');
      }
    }
  }

  // Semantic and architecture records are NEVER trusted from disk across processes.
  recomputedRecords.push(...allSemanticAndArchRecords);
  fallbackReasons.push(
    'Cross-process trust model requires recomputing semantic references, graph, and architecture rules',
  );

  const cacheStatus: PersistentCacheStatus =
    manifestCheck.valid &&
    invalidatedInputCount === 0 &&
    verifiedDiscovery !== undefined &&
    verifiedWorkspace !== undefined &&
    verifiedCompilerConfigs !== undefined
      ? 'hit'
      : 'partial-hit';

  return {
    loadResult,
    cacheStatus,
    cacheHit: true,
    compatible: true,
    reusedRecords: [...new Set(reusedRecords)],
    invalidatedRecords: [...new Set(invalidatedRecords)],
    recomputedRecords: [...new Set(recomputedRecords)],
    reusedInputCount,
    invalidatedInputCount: Math.max(
      invalidatedInputCount,
      totalInputs > 0 && cacheStatus === 'partial-hit'
        ? invalidatedInputCount
        : 0,
    ),
    recomputedInputCount,
    fallbackReasons: [...new Set(fallbackReasons)],
    ...(verifiedDiscovery ? { verifiedDiscovery } : {}),
    ...(verifiedWorkspace ? { verifiedWorkspace } : {}),
    ...(verifiedCompilerConfigs ? { verifiedCompilerConfigs } : {}),
    preverifiedFiles: snapshot.texts,
  };
}

export function buildCacheGenerationPayload(options: {
  readonly root: string;
  readonly analysis: ProjectAnalysis;
  readonly workspace: Workspace;
  readonly snapshot: DiscoveryFingerprint;
  readonly inputManifest: AnalysisInputManifest;
  readonly configFile: string;
  readonly configDigest: string;
  readonly configPresent: boolean;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly adapterCompatibility: CacheAdapterCompatibility;
  readonly compilerGroups: ReadonlyMap<string, readonly string[]>;
  readonly violationCount: number;
  readonly createdAt: string;
}): CacheGenerationPayload {
  const {
    root,
    analysis,
    workspace,
    snapshot,
    inputManifest,
    configFile,
    configDigest,
    configPresent,
    include,
    exclude,
    adapterCompatibility,
    compilerGroups,
    violationCount,
    createdAt,
  } = options;

  const manifestInputs = collectManifestInputs(snapshot);
  const configFiles = collectCompilerConfigInputs(snapshot);
  const trackedPaths = new Set<string>([
    ...analysis.candidateFiles,
    ...manifestInputs.map((item) => item.path),
    ...configFiles.map((item) => item.path),
    ...(configPresent ? [configFile] : []),
  ]);

  const collectedIgnores = collectActiveDiscoveryFromSnapshot(
    {
      root: snapshot.root,
      entries: snapshot.metadata,
      gitignores: snapshot.gitignores,
    },
    { include, exclude },
  );
  const ignoreInputs: CachePathDigest[] = collectedIgnores.valid
    ? collectedIgnores.ignoreInputs
    : [...snapshot.gitignores.entries()]
        .map(([ignorePath, info]) => ({
          path: ignorePath,
          digest: info.digest,
        }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  for (const item of ignoreInputs) {
    trackedPaths.add(item.path);
  }

  const sourceFingerprints: CacheSourceFingerprint[] = [];
  for (const rel of [...trackedPaths].sort()) {
    const meta = snapshot.metadata.get(rel);
    if (!meta || meta.kind !== 'file' || !meta.contentDigest) continue;
    sourceFingerprints.push({
      path: rel,
      contentDigest: meta.contentDigest,
      size: meta.size,
      oversized: meta.size > 2 * 1024 * 1024,
    });
  }

  const fileGroups: Record<string, string> = {};
  for (const [groupKey, files] of compilerGroups) {
    const groupRel =
      groupKey === '' ? '' : slash(path.relative(root, path.resolve(groupKey)));
    for (const file of files) {
      fileGroups[file] = groupRel;
    }
  }

  const uniqueDependencies = new Map<string, { from: string; to: string }>();
  for (const edge of analysis.edges) {
    if (!edge.to) continue;
    const key = `${edge.from}\0${edge.to}`;
    if (!uniqueDependencies.has(key)) {
      uniqueDependencies.set(key, { from: edge.from, to: edge.to });
    }
  }
  for (const input of inputManifest.inputs) {
    for (const owner of input.owners) {
      const key = `${owner}\0${input.path}`;
      if (!uniqueDependencies.has(key)) {
        uniqueDependencies.set(key, { from: owner, to: input.path });
      }
    }
  }
  const invalidationDependencies = [...uniqueDependencies.values()];

  const complete = !analysis.diagnostics.some(
    (diagnostic) => diagnostic.category === 'incomplete',
  );

  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    generationId: inputManifest.analysisGeneration,
    workspaceId: computeWorkspaceId(root),
    analyzerVersion: ARCHWEAVE_ANALYZER_VERSION,
    typescriptVersion: ARCHWEAVE_TYPESCRIPT_VERSION,
    graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
    createdAt,
    configFile,
    configDigest,
    configPresent,
    adapterCompatibility,
    complete,
    metrics: {
      files: analysis.files.length,
      candidateFiles: analysis.candidateFiles.length,
      packages: analysis.workspace.packages.length,
      dependencies: analysis.edges.length,
      symbols: analysis.symbols.length,
      exports: analysis.exports.length,
      diagnostics: analysis.diagnostics.length,
      violations: violationCount,
    },
    inputManifest,
    sourceFingerprints,
    discovery: {
      files: [...analysis.files],
      candidateFiles: [...analysis.candidateFiles],
      ignoreInputs,
      include: [...include],
      exclude: [...exclude],
    },
    workspace: {
      manifestInputs,
      packageRoots: workspace.packages.map((pkg) => pkg.relativePath).sort(),
      workspaceDigest: computeWorkspaceDigest(workspace),
    },
    compilerGroups: {
      configFiles,
      fileGroups,
    },
    invalidationDependencies,
  };
}

export interface PersistentCacheInspectionReport {
  readonly schemaVersion: 1;
  readonly root: string;
  readonly cacheDirectory: string;
  readonly exists: boolean;
  readonly valid: boolean;
  readonly status: PersistentCacheStatus;
  readonly hit: boolean;
  readonly compatible: boolean;
  readonly cacheSchemaVersion: number;
  readonly analyzerVersion: string;
  readonly typescriptVersion: string;
  readonly graphSchemaVersion: number;
  readonly configFile: string;
  readonly configDigest: string;
  readonly cacheSizeBytes: number;
  readonly generationCount: number;
  readonly latestGenerationId: string | null;
  readonly analysisGeneration: string | null;
  readonly analyzedAt: string | null;
  readonly complete: boolean | null;
  readonly reusedRecords: readonly string[];
  readonly invalidatedRecords: readonly string[];
  readonly recomputedRecords: readonly string[];
  readonly reusedInputCount: number;
  readonly invalidatedInputCount: number;
  readonly recomputedInputCount: number;
  readonly fallbackReasons: readonly string[];
  readonly analysisMode: 'full' | 'incremental' | 'reused';
  readonly trustModel: typeof CACHE_TRUST_MODEL;
  readonly metrics: CacheGenerationMetrics | null;
  readonly generations: readonly CacheGenerationSummary[];
  readonly limits: {
    readonly maxMetadataBytes: number;
    readonly maxGenerationBytes: number;
    readonly maxAggregateBytes: number;
    readonly maxEntries: number;
    readonly maxRetainedGenerations: number;
  };
  readonly internalWritesDocumented: string;
}

/** Read-only inspection of persistent cache and index freshness; never writes or deletes cache files. */
export async function inspectPersistentCacheStatus(
  directory: string,
  options: {
    readonly adapterRegistry?: FrameworkAdapterRegistry;
    readonly ruleRegistry?: RuleRegistry;
    readonly configFile?: string;
    readonly preset?: ArchitecturePreset;
  } = {},
): Promise<PersistentCacheInspectionReport> {
  const ruleRegistry =
    options.ruleRegistry ?? createDefaultRuleRegistry(options.adapterRegistry);
  const config = await readProjectConfig(directory, {
    ...(options.configFile ? { configFile: options.configFile } : {}),
    ruleRegistry,
  });
  const effectiveConfig: ProjectConfig = options.preset
    ? {
        ...(config ?? { schemaVersion: 1 }),
        architecture: {
          ...(config?.architecture ?? {}),
          preset: options.preset,
        },
      }
    : (config ?? { schemaVersion: 1 });
  const configFile = (options.configFile ?? CONFIG_FILE)
    .trim()
    .replaceAll('\\', '/');
  const configDigest = computeConfigDigest(effectiveConfig);
  const adapterCompatibility = computeAdapterCompatibility(
    options.adapterRegistry,
    ruleRegistry,
  );

  let layout: CachePathLayout;
  try {
    layout = (await resolveCacheLayout(directory, false)).layout;
  } catch (error) {
    if (error instanceof UnsafeCachePathError) {
      return {
        schemaVersion: 1,
        root: path.resolve(directory),
        cacheDirectory: path.join(
          path.resolve(directory),
          '.archweave',
          'cache',
        ),
        exists: true,
        valid: false,
        status: 'unsafe',
        hit: false,
        compatible: false,
        cacheSchemaVersion: CACHE_SCHEMA_VERSION,
        analyzerVersion: ARCHWEAVE_ANALYZER_VERSION,
        typescriptVersion: ARCHWEAVE_TYPESCRIPT_VERSION,
        graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
        configFile,
        configDigest,
        cacheSizeBytes: 0,
        generationCount: 0,
        latestGenerationId: null,
        analysisGeneration: null,
        analyzedAt: null,
        complete: null,
        reusedRecords: [],
        invalidatedRecords: [],
        recomputedRecords: [],
        reusedInputCount: 0,
        invalidatedInputCount: 0,
        recomputedInputCount: 0,
        fallbackReasons: [error.message],
        analysisMode: 'full',
        trustModel: CACHE_TRUST_MODEL,
        metrics: null,
        generations: [],
        limits: {
          maxMetadataBytes: MAX_CACHE_METADATA_BYTES,
          maxGenerationBytes: MAX_CACHE_GENERATION_BYTES,
          maxAggregateBytes: MAX_CACHE_AGGREGATE_BYTES,
          maxEntries: MAX_CACHE_DIR_ENTRIES,
          maxRetainedGenerations: MAX_CACHE_RETAINED_GENERATIONS,
        },
        internalWritesDocumented:
          'AnalysisSession and CLI analysis commands write validated cache generations under .archweave/cache/. Read-only inspection tools never mutate cache files.',
      };
    }
    throw error;
  }

  let exists = false;
  try {
    const inv = await inspectCacheStorageInventory(layout.canonicalRoot);
    exists = inv.exists;
  } catch (error) {
    exists = true;
    const message = error instanceof Error ? error.message : String(error);
    return {
      schemaVersion: 1,
      root: layout.canonicalRoot,
      cacheDirectory: layout.cacheDir,
      exists,
      valid: false,
      status: error instanceof UnsafeCachePathError ? 'unsafe' : 'corrupted',
      hit: false,
      compatible: false,
      cacheSchemaVersion: CACHE_SCHEMA_VERSION,
      analyzerVersion: ARCHWEAVE_ANALYZER_VERSION,
      typescriptVersion: ARCHWEAVE_TYPESCRIPT_VERSION,
      graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
      configFile,
      configDigest,
      cacheSizeBytes: 0,
      generationCount: 0,
      latestGenerationId: null,
      analysisGeneration: null,
      analyzedAt: null,
      complete: null,
      reusedRecords: [],
      invalidatedRecords: [],
      recomputedRecords: [],
      reusedInputCount: 0,
      invalidatedInputCount: 0,
      recomputedInputCount: 0,
      fallbackReasons: [message],
      analysisMode: 'full',
      trustModel: CACHE_TRUST_MODEL,
      metrics: null,
      generations: [],
      limits: {
        maxMetadataBytes: MAX_CACHE_METADATA_BYTES,
        maxGenerationBytes: MAX_CACHE_GENERATION_BYTES,
        maxAggregateBytes: MAX_CACHE_AGGREGATE_BYTES,
        maxEntries: MAX_CACHE_DIR_ENTRIES,
        maxRetainedGenerations: MAX_CACHE_RETAINED_GENERATIONS,
      },
      internalWritesDocumented:
        'AnalysisSession and CLI analysis commands write validated cache generations under .archweave/cache/. Read-only inspection tools never mutate cache files.',
    };
  }

  const loadResult = await loadPersistentCache(layout.canonicalRoot, {
    configFile,
    configDigest,
    adapterCompatibility,
  });

  const sampled = fingerprintWorkspace(layout.canonicalRoot, undefined, {
    retainTexts: true,
  });
  let plan: VerifiedCachePlan;
  try {
    plan = await verifyAndPlanCacheReuse({
      root: layout.canonicalRoot,
      loadResult,
      snapshot: sampled,
      config,
    });
  } finally {
    if (sampled) stripTransientFingerprintTexts(sampled);
  }

  const record = loadResult.state === 'loaded' ? loadResult.record : undefined;
  const meta = loadResult.metadata;

  return {
    schemaVersion: 1,
    root: layout.canonicalRoot,
    cacheDirectory: layout.cacheDir,
    exists,
    valid: loadResult.state === 'loaded',
    status: plan.cacheStatus,
    hit: plan.cacheHit,
    compatible: plan.compatible,
    cacheSchemaVersion: CACHE_SCHEMA_VERSION,
    analyzerVersion: ARCHWEAVE_ANALYZER_VERSION,
    typescriptVersion: ARCHWEAVE_TYPESCRIPT_VERSION,
    graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
    configFile,
    configDigest,
    cacheSizeBytes: loadResult.cacheSizeBytes,
    generationCount: meta?.generations.length ?? 0,
    latestGenerationId: meta?.latestGenerationId ?? null,
    analysisGeneration: record?.generationId ?? null,
    analyzedAt: record?.createdAt ?? null,
    complete: record?.complete ?? null,
    reusedRecords: plan.reusedRecords,
    invalidatedRecords: plan.invalidatedRecords,
    recomputedRecords: plan.recomputedRecords,
    reusedInputCount: plan.reusedInputCount,
    invalidatedInputCount: plan.invalidatedInputCount,
    recomputedInputCount: plan.recomputedInputCount,
    fallbackReasons: plan.fallbackReasons,
    analysisMode: 'full',
    trustModel: CACHE_TRUST_MODEL,
    metrics: record?.metrics ?? null,
    generations: meta?.generations ?? [],
    limits: {
      maxMetadataBytes: MAX_CACHE_METADATA_BYTES,
      maxGenerationBytes: MAX_CACHE_GENERATION_BYTES,
      maxAggregateBytes: MAX_CACHE_AGGREGATE_BYTES,
      maxEntries: MAX_CACHE_DIR_ENTRIES,
      maxRetainedGenerations: MAX_CACHE_RETAINED_GENERATIONS,
    },
    internalWritesDocumented:
      'AnalysisSession and CLI analysis commands write validated cache generations under .archweave/cache/. Read-only inspection tools never mutate cache files.',
  };
}

export function buildPersistentCacheReport(options: {
  readonly enabled: boolean;
  readonly plan?: VerifiedCachePlan;
  readonly cacheSizeBytes: number;
  readonly analysisGeneration: string | null;
  readonly analysisMode: 'full' | 'incremental' | 'reused';
  readonly totalDiscoveredFiles?: number;
  readonly extraFallbackReasons?: readonly string[];
  readonly overrideStatus?: PersistentCacheStatus;
}): PersistentCacheReport {
  const { enabled, plan, cacheSizeBytes, analysisGeneration, analysisMode } =
    options;
  const fallbackRecomputedCount = options.totalDiscoveredFiles ?? 0;
  if (!enabled) {
    return {
      enabled: false,
      hit: false,
      status: options.overrideStatus ?? 'disabled',
      compatible: false,
      cacheSizeBytes,
      analysisGeneration,
      reusedRecords: [],
      invalidatedRecords: [],
      recomputedRecords: [
        'discovery-inventory',
        'workspace-layout',
        'compiler-config-mapping',
        'input-manifest',
        'source-fingerprints',
        'parsed-syntax',
        'module-resolutions',
        'semantic-references',
        'graph-relationships',
        'architecture-classifications',
        'rule-evaluations',
      ],
      reusedInputCount: 0,
      invalidatedInputCount: 0,
      recomputedInputCount: fallbackRecomputedCount,
      fallbackReasons: [
        ...(options.extraFallbackReasons ?? ['Persistent cache disabled']),
      ],
      analysisMode,
      trustModel: CACHE_TRUST_MODEL,
    };
  }
  const fallbackReasons = [
    ...(plan?.fallbackReasons ?? []),
    ...(options.extraFallbackReasons ?? []),
  ];
  return {
    enabled: true,
    hit: options.overrideStatus ? false : (plan?.cacheHit ?? false),
    status: options.overrideStatus ?? plan?.cacheStatus ?? 'miss',
    compatible:
      options.overrideStatus === 'unsafe' ||
      options.overrideStatus === 'corrupted' ||
      options.overrideStatus === 'incompatible'
        ? false
        : (plan?.compatible ?? false),
    cacheSizeBytes,
    analysisGeneration,
    reusedRecords: plan?.reusedRecords ?? [],
    invalidatedRecords: plan?.invalidatedRecords ?? [],
    recomputedRecords: plan?.recomputedRecords ?? [
      'discovery-inventory',
      'workspace-layout',
      'compiler-config-mapping',
      'input-manifest',
      'source-fingerprints',
      'parsed-syntax',
      'module-resolutions',
      'semantic-references',
      'graph-relationships',
      'architecture-classifications',
      'rule-evaluations',
    ],
    reusedInputCount: plan?.reusedInputCount ?? 0,
    invalidatedInputCount: plan?.invalidatedInputCount ?? 0,
    recomputedInputCount: plan?.recomputedInputCount ?? fallbackRecomputedCount,
    fallbackReasons: [...new Set(fallbackReasons)],
    analysisMode,
    trustModel: CACHE_TRUST_MODEL,
  };
}
