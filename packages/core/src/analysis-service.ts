import path from 'node:path';
import type { InputTracker } from './input-tracking.js';
import type { CompilerSourceCache } from './parser/source-cache.js';
import type { TimingCollector } from './performance.js';
import type { AnalysisProgressCallback } from './contracts/index.js';
import { emitProgress } from './progress.js';
import {
  analyzeProject,
  findCycles,
  type AnalysisResult,
  type AnalyzeProjectHints,
} from './analyzer.js';
import type { ProjectAnalysis } from './analysis-types.js';
import {
  inspectArchitectureCandidates,
  type ArchitectureObservation,
  type ArchitecturePreset,
} from './architecture/index.js';
import {
  compareBaseline,
  DEFAULT_BASELINE_FILE,
  readBaseline,
  type BaselineComparison,
} from './baseline/index.js';
import { readProjectConfig, type ProjectConfig } from './config/index.js';
import { buildWorkspaceGraph } from './graph/build.js';
import type { GraphSnapshot } from './graph/index.js';
import {
  FrameworkAdapterRegistry,
  type FrameworkPackage,
} from './frameworks/index.js';
import {
  createDefaultRuleRegistry,
  evaluateArchitecture,
  type ArchitectureCheckResult,
  type RuleRegistry,
} from './rules/index.js';
import {
  discoverWorkspace,
  resolveWorkspaceImport,
  type Workspace,
  type WorkspacePackage,
} from './workspace/index.js';

export type { DetectedPackage, ProjectAnalysis } from './analysis-types.js';

export interface AnalyzeWorkspaceOptions {
  configFile?: string;
  ruleRegistry?: RuleRegistry;
}

function buildProjectAnalysisFromWorkspace(
  workspace: Workspace,
  analysis: AnalysisResult,
  registry: FrameworkAdapterRegistry,
): ProjectAnalysis {
  const resolvedDiagnostics = new Set<string>();
  const workspaceDiagnostics: AnalysisResult['diagnostics'] = [];
  const edges: ProjectAnalysis['edges'] = analysis.edges.map((edge) => {
    if (edge.resolution === 'resolved') return edge;
    const conditions =
      edge.kind === 'require'
        ? ['require', 'node']
        : edge.kind === 'type-import' || edge.kind === 'type-re-export'
          ? ['types', 'import', 'node']
          : ['import', 'node'];
    const resolved = resolveWorkspaceImport(
      workspace,
      edge.from,
      edge.specifier,
      analysis.files,
      conditions,
    );
    if (resolved.status === 'not-workspace') return edge;
    if (resolved.status === 'unresolved') {
      if (edge.resolution === 'unresolved') {
        resolvedDiagnostics.add(
          JSON.stringify([
            edge.from,
            edge.line,
            edge.column,
            `Unresolved module: ${edge.specifier}`,
          ]),
        );
        workspaceDiagnostics.push({
          file: edge.from,
          line: edge.line,
          column: edge.column,
          message: `Unresolved workspace import: ${edge.specifier} (${resolved.reason})`,
        });
      } else if (
        resolved.reason !== 'No explicit workspace dependency declaration'
      ) {
        workspaceDiagnostics.push({
          file: edge.from,
          line: edge.line,
          column: edge.column,
          message: `Workspace source mapping unavailable: ${edge.specifier} (${resolved.reason})`,
        });
      }
      return edge;
    }
    resolvedDiagnostics.add(
      JSON.stringify([
        edge.from,
        edge.line,
        edge.column,
        `Unresolved module: ${edge.specifier}`,
      ]),
    );
    return {
      ...edge,
      to: resolved.file,
      resolution: 'resolved',
      workspaceEvidence: resolved.evidence,
    };
  });
  const diagnostics = analysis.diagnostics
    .filter(
      (diagnostic) =>
        !resolvedDiagnostics.has(
          JSON.stringify([
            diagnostic.file,
            diagnostic.line,
            diagnostic.column,
            diagnostic.message,
          ]),
        ),
    )
    .concat(workspaceDiagnostics);
  const packages: WorkspacePackage[] = workspace.packages.length
    ? workspace.packages
    : [
        {
          path: analysis.root,
          relativePath: '.',
          manifest: {},
          internalDependencies: [],
        },
      ];
  const detectedPackages = packages.map((pkg) => {
    const prefix = pkg.relativePath === '.' ? '' : `${pkg.relativePath}/`;
    const ownedFiles = analysis.candidateFiles
      .filter(
        (file) =>
          file.startsWith(prefix) &&
          !packages.some(
            (other) =>
              other.relativePath !== '.' &&
              other.relativePath !== pkg.relativePath &&
              file.startsWith(`${other.relativePath}/`) &&
              (prefix === '' || other.relativePath.startsWith(prefix)),
          ),
      )
      .map((file) => file.slice(prefix.length));
    const manifest: {
      -readonly [K in keyof NonNullable<
        FrameworkPackage['manifest']
      >]: NonNullable<FrameworkPackage['manifest']>[K];
    } = {};
    for (const section of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ] as const) {
      const value = pkg.manifest[section];
      if (value && typeof value === 'object' && !Array.isArray(value))
        manifest[section] = Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        );
    }
    const adapters = registry
      .select({ root: pkg.path, files: ownedFiles, manifest })
      .map(({ detection, files }) => ({ ...detection, files }));
    return {
      path: pkg.relativePath,
      name: pkg.name,
      dependencies: pkg.internalDependencies,
      adapters,
    };
  });
  return {
    ...analysis,
    edges,
    diagnostics,
    cycles: findCycles(analysis.files, edges),
    runtimeCycles: findCycles(
      analysis.files,
      edges.filter(
        (edge) => edge.kind !== 'type-import' && edge.kind !== 'type-re-export',
      ),
    ),
    workspace: { packages: detectedPackages, warnings: workspace.warnings },
  };
}

/** Shared orchestration for clients; adapters are provided by the caller. */
export async function analyzeWorkspace(
  root: string,
  registry = new FrameworkAdapterRegistry(),
  options: AnalyzeWorkspaceOptions = {},
): Promise<ProjectAnalysis> {
  const ruleRegistry =
    options.ruleRegistry ?? createDefaultRuleRegistry(registry);
  const config = await readProjectConfig(root, {
    ...(options.configFile ? { configFile: options.configFile } : {}),
    ruleRegistry,
  });
  const workspace = await discoverWorkspace(root);
  const analysis = analyzeProject(
    workspace.root,
    (from, specifier, files) => {
      const result = resolveWorkspaceImport(workspace, from, specifier, files, [
        'types',
        'import',
        'node',
      ]);
      return result.status === 'resolved' ? result.file : undefined;
    },
    config?.include || config?.exclude
      ? { include: config.include, exclude: config.exclude }
      : undefined,
  );
  return buildProjectAnalysisFromWorkspace(workspace, analysis, registry);
}

/** Analyze and serialize a shared workspace graph for CLI, MCP, and other clients. */
export async function analyzeWorkspaceGraph(
  root: string,
  registry = new FrameworkAdapterRegistry(),
  options: AnalyzeWorkspaceOptions = {},
) {
  const analysis = await analyzeWorkspace(root, registry, options);
  return { ...analysis, graph: buildWorkspaceGraph(analysis) };
}

export interface CheckWorkspaceOptions extends AnalyzeWorkspaceOptions {
  /** Optional wall-clock measurements; nested measurements overlap. */
  timings?: TimingCollector;
  adapterRegistry?: FrameworkAdapterRegistry;
  preset?: ArchitecturePreset;
  useBaseline?: boolean;
  baselineFile?: string;
  onProgress?: AnalysisProgressCallback;
}

export interface WorkspaceCheckReport {
  analysis: ProjectAnalysis;
  graph: GraphSnapshot;
  workspace: Workspace;
  config?: ProjectConfig;
  check: ArchitectureCheckResult;
  baselineComparison?: BaselineComparison;
  observations: ArchitectureObservation[];
}

export interface CheckWorkspaceHints extends AnalyzeProjectHints {
  readonly verifiedWorkspace?: Workspace;
}

/** Run full workspace analysis, graph build, architecture rule evaluation, and optional baseline comparison. */
export async function checkWorkspace(
  root: string,
  options: CheckWorkspaceOptions = {},
  tracker?: InputTracker,
  sourceCache?: CompilerSourceCache,
  hints?: CheckWorkspaceHints,
): Promise<WorkspaceCheckReport> {
  const adapterRegistry =
    options.adapterRegistry ?? new FrameworkAdapterRegistry();
  const ruleRegistry =
    options.ruleRegistry ?? createDefaultRuleRegistry(adapterRegistry);
  const onProgress = options.onProgress;
  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'workspace-discovery',
    message: 'Discovering workspace and configuration',
  });
  tracker?.observe(
    path.resolve(root, options.configFile ?? 'archweave.config.json'),
    true,
  );
  const config = await readProjectConfig(root, {
    ...(options.configFile ? { configFile: options.configFile } : {}),
    ruleRegistry,
  });
  const workspace = hints?.verifiedWorkspace ?? (await discoverWorkspace(root));
  const rawAnalysis = analyzeProject(
    workspace.root,
    (from, specifier, files) => {
      const result = resolveWorkspaceImport(workspace, from, specifier, files, [
        'types',
        'import',
        'node',
      ]);
      return result.status === 'resolved' ? result.file : undefined;
    },
    config?.include || config?.exclude
      ? { include: config.include, exclude: config.exclude }
      : undefined,
    tracker,
    sourceCache,
    options.timings,
    {
      ...hints,
      ...(onProgress ? { onProgress } : {}),
      completeDiscoveryStage: true,
    },
  );
  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'dependency-resolution',
    message: 'Resolving workspace dependencies and adapters',
  });
  const analysis = buildProjectAnalysisFromWorkspace(
    workspace,
    rawAnalysis,
    adapterRegistry,
  );
  emitProgress(onProgress, {
    type: 'stage-complete',
    stage: 'dependency-resolution',
    message: `Resolved ${analysis.edges.length} dependency edge(s)`,
  });
  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'graph-construction',
    message: 'Constructing dependency graph',
  });
  const graph = options.timings
    ? options.timings.measure('graphConstruction', () =>
        buildWorkspaceGraph(analysis),
      )
    : buildWorkspaceGraph(analysis);
  emitProgress(onProgress, {
    type: 'stage-complete',
    stage: 'graph-construction',
    message: `Built graph (${graph.nodes.length} nodes, ${graph.edges.length} edges)`,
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

  const evaluate = () =>
    evaluateArchitecture({
      analysis,
      graph,
      workspace,
      config: effectiveConfig,
      registry: ruleRegistry,
      ...(options.timings ? { timings: options.timings } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
  const check = options.timings
    ? options.timings.measure('ruleEvaluationAndClassification', evaluate)
    : evaluate();

  let baselineComparison: BaselineComparison | undefined;
  if (options.useBaseline || options.baselineFile) {
    const targetBaselinePath =
      options.baselineFile ?? config?.baseline ?? DEFAULT_BASELINE_FILE;
    tracker?.observe(path.resolve(workspace.root, targetBaselinePath), true);
    const loaded = await readBaseline(workspace.root, targetBaselinePath);
    if (!loaded) {
      throw new Error(
        `Baseline file not found: ${targetBaselinePath}. Run "archweave baseline create" first.`,
      );
    }
    const compare = () =>
      compareBaseline(check, loaded.baseline, {
        knownFiles: new Set(analysis.candidateFiles),
        baselinePath: targetBaselinePath,
        analysisComplete: !analysis.diagnostics.some(
          (diagnostic) => diagnostic.category === 'incomplete',
        ),
      });
    baselineComparison = options.timings
      ? options.timings.measure('baselineComparison', compare)
      : compare();
  }

  return {
    analysis,
    graph,
    workspace,
    ...(config ? { config } : {}),
    check,
    ...(baselineComparison ? { baselineComparison } : {}),
    observations: inspectArchitectureCandidates(analysis),
  };
}
