import path from 'node:path';
import type { InputTracker } from './input-tracking.js';
import type {
  AnalysisDiagnostic,
  AnalysisEdge,
  AnalysisExport,
  AnalysisResult,
  AnalysisSymbol,
  SemanticModuleResolver,
  SemanticReference,
} from './analysis-types.js';
import {
  discoverSourceFiles,
  type DiscoveryOptions,
} from './discovery/source-files.js';
import { DirectedGraph } from './graph/index.js';
import {
  createCompilerContext,
  type CompilerContextHints,
} from './parser/compiler-context.js';
import type { CompilerSourceCache } from './parser/source-cache.js';
import { parseSource } from './parser/parse-source.js';
import { collectReferences } from './semantic/references.js';
import type { TimingCollector } from './performance.js';
import type { AnalysisProgressCallback } from './contracts/index.js';
import { emitProgress, progressStep } from './progress.js';

export type {
  AnalysisDiagnostic,
  AnalysisEdge,
  AnalysisExport,
  AnalysisResult,
  AnalysisSymbol,
  SemanticModuleResolver,
  SemanticReference,
} from './analysis-types.js';

export interface AnalyzeProjectHints {
  readonly verifiedDiscovery?: {
    readonly root: string;
    readonly files: string[];
    readonly candidateFiles: string[];
  };
  readonly compilerContextHints?: CompilerContextHints;
  readonly onCompilerGroups?: (
    groups: ReadonlyMap<string, readonly string[]>,
  ) => void;
  readonly onProgress?: AnalysisProgressCallback;
  readonly completeDiscoveryStage?: boolean;
}

/** Analyze source without executing project code or reading outside the workspace. */
export function analyzeProject(
  projectRoot: string,
  resolveSemanticModule?: SemanticModuleResolver,
  discoveryOptions?: DiscoveryOptions,
  tracker?: InputTracker,
  sourceCache?: CompilerSourceCache,
  timings?: TimingCollector,
  hints?: AnalyzeProjectHints,
): AnalysisResult {
  const diagnostics: AnalysisDiagnostic[] = [];
  const discover = () =>
    hints?.verifiedDiscovery ??
    discoverSourceFiles(projectRoot, diagnostics, discoveryOptions);
  const { root, files, candidateFiles } = timings
    ? timings.measure('sourceDiscovery', discover)
    : discover();
  if (hints?.completeDiscoveryStage) {
    emitProgress(hints.onProgress, {
      type: 'stage-complete',
      stage: 'workspace-discovery',
      message: `Discovered ${files.length} source file(s)`,
    });
  }
  const onProgress = hints?.onProgress;
  emitProgress(onProgress, {
    type: 'stage-start',
    stage: 'source-parsing',
    message: `Parsing ${files.length} source file(s)`,
  });
  const totalFiles = files.length;
  const step = progressStep(totalFiles);
  let completedFiles = 0;
  const edges: AnalysisEdge[] = [];
  const symbols: AnalysisSymbol[] = [];
  const exports: AnalysisExport[] = [];
  const references: SemanticReference[] = [];
  const known = new Set(files);
  const compiler = createCompilerContext(
    root,
    diagnostics,
    files,
    resolveSemanticModule,
    tracker,
    sourceCache,
    timings,
    hints?.compilerContextHints,
  );
  const groups = new Map<
    string,
    {
      options: ReturnType<typeof compiler.optionsFor>['options'];
      files: string[];
    }
  >();
  for (const file of files) {
    const absolute = path.join(root, file);
    const { key, options } = compiler.optionsFor(absolute);
    const group = groups.get(key) ?? { options, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  if (hints?.onCompilerGroups) {
    const mapped = new Map<string, readonly string[]>();
    for (const [key, group] of groups) {
      mapped.set(key, [...group.files]);
    }
    hints.onCompilerGroups(mapped);
  }
  for (const [groupKey, group] of groups) {
    const program = compiler.createProgram(
      group.files.map((file) => path.join(root, file)),
      group.options,
      groupKey,
    );
    const checker = timings
      ? timings.measure('typeCheckerInitialization', () =>
          program.getTypeChecker(),
        )
      : program.getTypeChecker();
    for (const file of group.files) {
      const source = program.getSourceFile(path.join(root, file));
      if (!source) {
        diagnostics.push({
          file,
          category: 'incomplete',
          line: 1,
          column: 1,
          message: 'Source file could not be read within the workspace',
        });
        continue;
      }
      const parse = () =>
        parseSource({
          root,
          file,
          source,
          checker,
          options: group.options,
          host: compiler.host,
          known,
          edges,
          symbols,
          exports,
          diagnostics,
          ...(timings ? { timings } : {}),
        });
      const extract = () =>
        tracker ? tracker.withOwner(path.join(root, file), parse) : parse();
      if (timings) timings.measure('symbolAndDependencyExtraction', extract);
      else extract();
      const refs = () => collectReferences(root, file, source, checker, known);
      references.push(
        ...(timings
          ? timings.measure('semanticReferenceExtraction', refs)
          : refs()),
      );
      sourceCache?.recordReanalysis(path.join(root, file));
      completedFiles += 1;
      if (
        completedFiles === 1 ||
        completedFiles === totalFiles ||
        completedFiles % step === 0
      ) {
        emitProgress(onProgress, {
          type: 'progress',
          stage: 'source-parsing',
          completed: completedFiles,
          total: totalFiles,
          message: `Parsed ${completedFiles}/${totalFiles} source file(s)`,
        });
      }
    }
  }
  emitProgress(onProgress, {
    type: 'stage-complete',
    stage: 'source-parsing',
    message: `Parsed ${totalFiles} source file(s)`,
  });
  // Programs retain their compiler hosts. Release predecessor maps so a
  // long-lived session cannot retain an unbounded chain of generations.
  sourceCache?.finishGeneration();
  return {
    schemaVersion: 1,
    root,
    files,
    candidateFiles,
    edges,
    symbols,
    exports,
    references,
    diagnostics,
    cycles: findCycles(files, edges),
  };
}

/** Compatibility helper backed by the shared graph engine. */
export function findCycles(files: string[], edges: AnalysisEdge[]): string[][] {
  const graph = new DirectedGraph();
  const nodes = new Map(
    files.map((file) => [file, graph.addNode('file', file)]),
  );
  for (const edge of edges) {
    const from = nodes.get(edge.from);
    const to = edge.to ? nodes.get(edge.to) : undefined;
    if (from && to)
      graph.addEdge({
        from: from.id,
        to: to.id,
        kind: 'imports',
        origin: `${edge.from}:${edge.line}:${edge.column}:${edge.kind}`,
        resolution: 'resolved',
        dependencyKind:
          edge.kind === 'type-import' || edge.kind === 'type-re-export'
            ? 'type'
            : 'runtime',
      });
  }
  return graph
    .cycles({ maxNodes: Math.max(1, files.length) })
    .map((component) =>
      component
        .map((node) => node.key)
        .sort((a, b) => a.localeCompare(b, 'en')),
    )
    .sort((a, b) => a[0].localeCompare(b[0], 'en'));
}
