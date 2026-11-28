import type { FrameworkDetection } from './frameworks/adapter.js';
import type { WorkspaceDependency } from './workspace/index.js';

export interface AnalysisEdge {
  from: string;
  to: string | null;
  specifier: string;
  kind:
    | 'import'
    | 'type-import'
    | 're-export'
    | 'type-re-export'
    | 'dynamic-import'
    | 'require';
  resolution: 'resolved' | 'external' | 'unresolved';
  line: number;
  column: number;
}
/** Deterministic for a fixed source location; edits that move declarations change IDs. */
export interface AnalysisSymbol {
  id: string;
  file: string;
  name: string;
  kind: string;
  line: number;
  column: number;
}
export interface AnalysisDiagnostic {
  file: string;
  message: string;
  /** Input could not be fully analyzed; absence of findings is not conclusive. */
  category?: 'incomplete';
  line: number;
  column: number;
}
export interface AnalysisExport {
  file: string;
  name: string;
  kind: 'named' | 'default' | 're-export' | 'export-all';
  localName?: string;
  specifier?: string;
  typeOnly: boolean;
  line: number;
  column: number;
}
export interface SemanticReference {
  file: string;
  line: number;
  column: number;
  sourceId?: string;
  target: {
    id: string;
    file: string;
    name: string;
    line: number;
    column: number;
  };
  kind: 'reference' | 'call' | 'extends' | 'implements';
}
export interface AnalysisResult {
  schemaVersion: 1;
  root: string;
  files: string[];
  /** Discovered source and framework configuration paths; Vue files are not parsed. */
  candidateFiles: string[];
  edges: AnalysisEdge[];
  symbols: AnalysisSymbol[];
  exports: AnalysisExport[];
  references: SemanticReference[];
  diagnostics: AnalysisDiagnostic[];
  cycles: string[][];
}

/** Optional semantic mapping for known source files. Resolution never authorizes new filesystem reads. */
export type SemanticModuleResolver = (
  fromFile: string,
  specifier: string,
  knownFiles: readonly string[],
) => string | undefined;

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
