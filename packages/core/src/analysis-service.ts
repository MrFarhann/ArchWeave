import {
  analyzeProject,
  findCycles,
  type AnalysisEdge,
  type AnalysisResult,
} from './analyzer.js';
import { readProjectConfig } from './config/index.js';
import { buildWorkspaceGraph } from './graph/build.js';
import {
  FrameworkAdapterRegistry,
  type FrameworkDetection,
  type FrameworkPackage,
} from './frameworks/index.js';
import {
  discoverWorkspace,
  resolveWorkspaceImport,
  type WorkspaceDependency,
} from './workspace/index.js';

export interface DetectedPackage {
  path: string;
  name?: string;
  dependencies: WorkspaceDependency[];
  adapters: Array<FrameworkDetection & { files: readonly string[] }>;
}
export interface ProjectAnalysis extends Omit<AnalysisResult, 'edges'> {
  edges: Array<
    AnalysisEdge & {
      workspaceEvidence?:
        | 'explicit-workspace'
        | 'explicit-path'
        | 'self-reference';
    }
  >;
  workspace: { packages: DetectedPackage[]; warnings: string[] };
  /** Cycles after excluding type-only edges; `cycles` includes both. */
  runtimeCycles: string[][];
}

/** Shared orchestration for clients; adapters are provided by the caller. */
export async function analyzeWorkspace(
  root: string,
  registry = new FrameworkAdapterRegistry(),
): Promise<ProjectAnalysis> {
  await readProjectConfig(root);
  const workspace = await discoverWorkspace(root);
  const analysis = analyzeProject(workspace.root, (from, specifier, files) => {
    const result = resolveWorkspaceImport(workspace, from, specifier, files, [
      'types',
      'import',
      'node',
    ]);
    return result.status === 'resolved' ? result.file : undefined;
  });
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
  const packages = workspace.packages.length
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
      name: 'name' in pkg ? pkg.name : undefined,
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

/** Analyze and serialize a shared workspace graph for CLI, MCP, and other clients. */
export async function analyzeWorkspaceGraph(
  root: string,
  registry = new FrameworkAdapterRegistry(),
) {
  const analysis = await analyzeWorkspace(root, registry);
  return { ...analysis, graph: buildWorkspaceGraph(analysis) };
}
