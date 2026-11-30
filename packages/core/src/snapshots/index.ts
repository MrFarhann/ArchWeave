import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import type { RuleRegistry } from '../rules/registry.js';
import { prepareEffectivePolicy } from '../rules/engine.js';
import type { AnalysisSessionSnapshot } from '../session/index.js';
import { computeConfigDigest } from '../config/index.js';

type Classification = [
  string,
  string,
  string,
  string,
  string,
  boolean,
  boolean,
];
type Relationship = [string, string, string];
type Violation = [string, string, string, string, string];
type ApiExport = [string, string, string, boolean];

/** A deterministic architecture projection. It contains metadata, never source text. */
export interface ArchitectureSnapshot {
  schemaVersion: 1;
  analyzerVersion: string;
  id: string;
  workspaceId: string;
  sourceFingerprint: string;
  configDigest: string;
  complete: boolean;
  revision?: string;
  classifications: Classification[];
  packageRelationships: Relationship[];
  fileDependencies: Relationship[];
  crossModuleDependencies: Relationship[];
  violations: Violation[];
  cycles: string[][];
  publicApi: ApiExport[];
  metrics: {
    files: number;
    packages: number;
    dependencies: number;
    violations: number;
    cycles: number;
  };
}

type Payload = Omit<ArchitectureSnapshot, 'id'>;
// Read the version shipped with the analyzer; a release changing snapshot
// semantics must also bump the version or snapshot schema.
const packageMetadata = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version?: unknown };
if (typeof packageMetadata.version !== 'string' || !packageMetadata.version)
  throw new Error('ArchWeave package version unavailable');
export const ARCHITECTURE_SNAPSHOT_ANALYZER_VERSION = packageMetadata.version;
const analyzerVersion = ARCHITECTURE_SNAPSHOT_ANALYZER_VERSION;
const sha = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
const byJson = <T>(a: T, b: T): number =>
  JSON.stringify(a).localeCompare(JSON.stringify(b), 'en');
const sortedUnique = <T>(items: T[]): T[] => {
  const unique = new Map(items.map((item) => [JSON.stringify(item), item]));
  return [...unique.values()].sort(byJson);
};
const snapshotId = (payload: Payload): string =>
  `snapshot:${sha(JSON.stringify(payload))}`;

/**
 * The caller supplies a SHA-256 source fingerprint and is responsible for
 * establishing its correctness and relation to the report. This function
 * validates its syntax only; it does not verify it or bind it to the session.
 * An unverified session is never accepted as a point-in-time snapshot.
 */
export function createArchitectureSnapshot(
  snapshot: AnalysisSessionSnapshot,
  options: {
    sourceFingerprint: string;
    revision?: string;
    ruleRegistry?: RuleRegistry;
  },
): ArchitectureSnapshot {
  if (snapshot.freshness === 'not-verified')
    throw new Error('Cannot snapshot unverified analysis');
  if (!/^[a-f0-9]{64}$/.test(options.sourceFingerprint))
    throw new Error('Invalid source fingerprint');
  if (
    options.revision !== undefined &&
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(options.revision)
  )
    throw new Error('Invalid Git revision');
  const { report } = snapshot;
  if (
    computeConfigDigest(report.config ?? { schemaVersion: 1 }) !==
    report.check.configDigest
  ) {
    throw new Error(
      'Effective configuration unavailable for snapshot classification',
    );
  }
  const policy = prepareEffectivePolicy({
    analysis: report.analysis,
    workspace: report.workspace,
    config: report.config,
    registry: options.ruleRegistry,
  });
  const classifications: Classification[] = [
    ...policy.classification.classifications.values(),
  ].map((item) => [
    item.file,
    item.packagePath,
    item.moduleScopeKey ?? '',
    item.layer ?? '',
    item.feature ?? item.domain ?? '',
    item.isPublicApi,
    item.isInternal,
  ]);
  const byFile = new Map(classifications.map((item) => [item[0], item]));
  const fileDependencies: Relationship[] = report.analysis.edges.map((edge) => [
    edge.from,
    edge.to ?? edge.specifier,
    `${edge.kind}:${edge.resolution}`,
  ]);
  const crossModuleDependencies: Relationship[] = [];
  for (const edge of report.analysis.edges) {
    if (edge.resolution !== 'resolved' || !edge.to) continue;
    const from = byFile.get(edge.from)?.[2];
    const to = byFile.get(edge.to)?.[2];
    if (from && to && from !== to)
      crossModuleDependencies.push([edge.from, edge.to, edge.kind]);
  }
  const packageRelationships: Relationship[] =
    report.analysis.workspace.packages.flatMap((pkg) =>
      pkg.dependencies.map(
        (dependency): Relationship => [
          pkg.path,
          dependency.targetPath,
          `${dependency.section}:${dependency.evidence}`,
        ],
      ),
    );
  const violations: Violation[] = report.check.violations.map((item) => [
    item.fingerprint,
    item.ruleId,
    item.file,
    item.target ?? '',
    item.severity,
  ]);
  const cycles = report.analysis.cycles.map((cycle) => [...cycle].sort());
  const publicApi: ApiExport[] = report.analysis.exports
    .filter((item) => byFile.get(item.file)?.[5])
    .map((item) => [item.file, item.name, item.kind, item.typeOnly]);
  const payload: Payload = {
    schemaVersion: 1,
    analyzerVersion,
    workspaceId: `workspace:${sha(realpathSync.native(report.analysis.root))}`,
    sourceFingerprint: options.sourceFingerprint,
    configDigest: report.check.configDigest,
    complete:
      snapshot.complete &&
      !report.analysis.diagnostics.some((d) => d.category === 'incomplete'),
    ...(options.revision ? { revision: options.revision } : {}),
    classifications: sortedUnique(classifications),
    packageRelationships: sortedUnique(packageRelationships),
    fileDependencies: sortedUnique(fileDependencies),
    crossModuleDependencies: sortedUnique(crossModuleDependencies),
    violations: sortedUnique(violations),
    cycles: sortedUnique(cycles),
    publicApi: sortedUnique(publicApi),
    metrics: {
      files: report.analysis.files.length,
      packages: report.analysis.workspace.packages.length,
      dependencies: report.analysis.edges.length,
      violations: report.check.violations.length,
      cycles: report.analysis.cycles.length,
    },
  };
  return { ...payload, id: snapshotId(payload) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reject malformed or corrupted input. The digest is not authentication. */
export function validateArchitectureSnapshot(
  value: unknown,
): ArchitectureSnapshot {
  if (!isRecord(value) || value.schemaVersion !== 1)
    throw new Error('Invalid or unsupported architecture snapshot schema');
  const keys = [
    'schemaVersion',
    'analyzerVersion',
    'id',
    'workspaceId',
    'sourceFingerprint',
    'configDigest',
    'complete',
    'revision',
    'classifications',
    'packageRelationships',
    'fileDependencies',
    'crossModuleDependencies',
    'violations',
    'cycles',
    'publicApi',
    'metrics',
  ];
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error('Invalid architecture snapshot fields');
  if (
    typeof value.id !== 'string' ||
    !/^snapshot:[a-f0-9]{64}$/.test(value.id) ||
    typeof value.workspaceId !== 'string' ||
    !/^workspace:[a-f0-9]{64}$/.test(value.workspaceId) ||
    typeof value.analyzerVersion !== 'string' ||
    value.analyzerVersion.length < 1 ||
    value.analyzerVersion.length > 100 ||
    typeof value.sourceFingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sourceFingerprint) ||
    typeof value.configDigest !== 'string' ||
    !/^cfg:[a-f0-9]{24}$/.test(value.configDigest) ||
    typeof value.complete !== 'boolean' ||
    (value.revision !== undefined &&
      (typeof value.revision !== 'string' ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.revision)))
  )
    throw new Error('Invalid architecture snapshot metadata');
  const tuple = (raw: unknown, types: string[]): boolean =>
    Array.isArray(raw) &&
    raw.length === types.length &&
    raw.every((entry, index) => typeof entry === types[index]);
  const list = (raw: unknown, types: string[]): boolean =>
    Array.isArray(raw) &&
    raw.length <= 1_000_000 &&
    raw.every((entry) => tuple(entry, types)) &&
    JSON.stringify(raw) === JSON.stringify(sortedUnique(raw));
  if (
    !list(value.classifications, [
      'string',
      'string',
      'string',
      'string',
      'string',
      'boolean',
      'boolean',
    ]) ||
    !list(value.packageRelationships, ['string', 'string', 'string']) ||
    !list(value.fileDependencies, ['string', 'string', 'string']) ||
    !list(value.crossModuleDependencies, ['string', 'string', 'string']) ||
    !list(value.violations, [
      'string',
      'string',
      'string',
      'string',
      'string',
    ]) ||
    !list(value.publicApi, ['string', 'string', 'string', 'boolean']) ||
    !Array.isArray(value.cycles) ||
    value.cycles.length > 1_000_000 ||
    !value.cycles.every(
      (cycle) =>
        Array.isArray(cycle) &&
        cycle.length > 0 &&
        cycle.every((item) => typeof item === 'string') &&
        JSON.stringify(cycle) === JSON.stringify([...cycle].sort()),
    ) ||
    JSON.stringify(value.cycles) !== JSON.stringify(sortedUnique(value.cycles))
  )
    throw new Error('Invalid architecture snapshot data');
  if (
    !isRecord(value.metrics) ||
    Object.keys(value.metrics).sort().join(',') !==
      'cycles,dependencies,files,packages,violations' ||
    Object.values(value.metrics).some(
      (entry) => !Number.isSafeInteger(entry) || (entry as number) < 0,
    )
  )
    throw new Error('Invalid architecture snapshot metrics');
  // Reconstruct the exact schema in canonical order; never trust object key order from disk.
  const payload: Payload = {
    schemaVersion: 1,
    analyzerVersion: value.analyzerVersion,
    workspaceId: value.workspaceId,
    sourceFingerprint: value.sourceFingerprint,
    configDigest: value.configDigest,
    complete: value.complete,
    ...(typeof value.revision === 'string' ? { revision: value.revision } : {}),
    classifications: value.classifications as Classification[],
    packageRelationships: value.packageRelationships as Relationship[],
    fileDependencies: value.fileDependencies as Relationship[],
    crossModuleDependencies: value.crossModuleDependencies as Relationship[],
    violations: value.violations as Violation[],
    cycles: value.cycles as string[][],
    publicApi: value.publicApi as ApiExport[],
    metrics: {
      files: value.metrics.files as number,
      packages: value.metrics.packages as number,
      dependencies: value.metrics.dependencies as number,
      violations: value.metrics.violations as number,
      cycles: value.metrics.cycles as number,
    },
  };
  if (snapshotId(payload) !== value.id)
    throw new Error('Architecture snapshot integrity check failed');
  return { ...payload, id: value.id };
}

export interface ArchitectureSnapshotComparison {
  configChanged: boolean;
  sourceChanged: boolean;
  attribution: 'unknown';
  warnings: string[];
  classifications: { added: Classification[]; removed: Classification[] };
  packageRelationships: { added: Relationship[]; removed: Relationship[] };
  fileDependencies: { added: Relationship[]; removed: Relationship[] };
  crossModuleDependencies: { added: Relationship[]; removed: Relationship[] };
  violations: { added: Violation[]; removed: Violation[] };
  cycles: { added: string[][]; removed: string[][] };
  publicApi: { added: ApiExport[]; removed: ApiExport[] };
}

function delta<T>(before: T[], after: T[]): { added: T[]; removed: T[] } {
  const previous = new Set(before.map((item) => JSON.stringify(item)));
  const current = new Set(after.map((item) => JSON.stringify(item)));
  return {
    added: after.filter((item) => !previous.has(JSON.stringify(item))),
    removed: before.filter((item) => !current.has(JSON.stringify(item))),
  };
}

/** Differences are observations; source/policy attribution is conditional on supplied fingerprints. */
export function compareArchitectureSnapshots(
  first: unknown,
  second: unknown,
): ArchitectureSnapshotComparison {
  const before = validateArchitectureSnapshot(first);
  const after = validateArchitectureSnapshot(second);
  if (before.workspaceId !== after.workspaceId)
    throw new Error(
      'Incompatible architecture snapshots: workspace identities differ',
    );
  if (before.analyzerVersion !== after.analyzerVersion)
    throw new Error(
      'Incompatible architecture snapshots: analyzer versions differ',
    );
  if (!before.complete || !after.complete)
    throw new Error('Cannot compare incomplete architecture snapshots');
  const configChanged = before.configDigest !== after.configDigest;
  const sourceChanged = before.sourceFingerprint !== after.sourceFingerprint;
  return {
    configChanged,
    sourceChanged,
    attribution: 'unknown',
    warnings: [
      'Differences are observations; external declarations, resolution inputs, and tool versions can also affect analysis.',
      ...(configChanged
        ? [
            'Policy configuration changed; policy-sensitive differences cannot be attributed to source changes alone.',
          ]
        : []),
    ],
    classifications: delta(before.classifications, after.classifications),
    packageRelationships: delta(
      before.packageRelationships,
      after.packageRelationships,
    ),
    fileDependencies: delta(before.fileDependencies, after.fileDependencies),
    crossModuleDependencies: delta(
      before.crossModuleDependencies,
      after.crossModuleDependencies,
    ),
    violations: delta(before.violations, after.violations),
    cycles: delta(before.cycles, after.cycles),
    publicApi: delta(before.publicApi, after.publicApi),
  };
}
