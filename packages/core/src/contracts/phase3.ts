/**
 * Phase 3 public contracts (MCP Server, Agent Context Engine, Agent Instructions/Skills).
 * Public contracts for Phase 3 agent-facing features.
 */

export type ContextProfile = 'compact' | 'standard' | 'detailed';

export type ContextTaskKind =
  | 'auto'
  | 'edit'
  | 'add-feature'
  | 'refactor'
  | 'fix-violation'
  | 'investigate-dependency';

export interface ContextTokenEstimate {
  /** Deterministic chars/4 heuristic; not an exact model tokenizer count. */
  readonly estimatedTokens: number;
  readonly budgetTokens: number;
  readonly chars: number;
  readonly bytes: number;
  readonly method: 'json-chars-div-4-heuristic';
}

export interface ContextRetrievalRequest {
  readonly root: string;
  readonly targetFiles?: readonly string[];
  readonly query?: string;
  readonly profile?: ContextProfile;
  readonly taskKind?: ContextTaskKind;
  readonly maxTokens?: number;
  readonly maxFiles?: number;
  readonly includeTests?: boolean;
  readonly includeImpact?: boolean;
  readonly includeReasons?: boolean;
  readonly includeScores?: boolean;
  readonly includeEffectiveRules?: boolean | 'active';
  readonly includeLimitations?: boolean;
  /** Static graph expansion depth, 0–5; defaults to 1. */
  readonly traversalDepth?: number;
  /** Optional ranking signal weights; each must be an integer from 0 to 1000. */
  readonly rankingWeights?: Partial<ContextRankingWeights>;
}

export interface ContextRankingWeights {
  readonly path: number;
  readonly exactSymbol: number;
  readonly partialSymbol: number;
  readonly package: number;
  readonly module: number;
  readonly layer: number;
  readonly feature: number;
  readonly domain: number;
  readonly dependency: number;
  readonly dependent: number;
  readonly test: number;
}

export interface ContextFileEntry {
  readonly file: string;
  readonly packagePath: string;
  readonly module?: string;
  readonly layer?: string;
  readonly feature?: string;
  readonly domain?: string;
  readonly isPublicApi: boolean;
  /** Classified internal status, when classification is available. */
  readonly isInternal?: boolean;
  /** Effective settings include disabled rules to make overrides explicit. */
  readonly effectiveRules?: readonly {
    readonly ruleId: string;
    readonly severity: 'off' | 'info' | 'warn' | 'error';
  }[];
  /** Applicable file naming policy; user-provided regex and messages are not exposed. */
  readonly namingConventions?: readonly {
    readonly kind: 'file';
    readonly severity: 'info' | 'warn' | 'error';
    readonly style?:
      | 'kebab-case'
      | 'camelCase'
      | 'PascalCase'
      | 'snake_case'
      | 'SCREAMING_SNAKE_CASE';
    readonly hasRegex: boolean;
    readonly hasPrefix: boolean;
    readonly hasSuffix: boolean;
    readonly stripAllExtensions: boolean;
  }[];
  readonly relevanceReason?: string;
  readonly score?: number;
}

export interface ContextModuleReference {
  readonly packagePath: string;
  readonly kind: 'module' | 'feature' | 'domain';
  readonly key: string;
}

export interface ContextBundle {
  readonly schemaVersion: 1;
  readonly root: string;
  readonly files: readonly ContextFileEntry[];
  readonly boundaryConstraints: readonly string[];
  readonly truncated: boolean;
  readonly profile?: ContextProfile;
  readonly taskKind?: Exclude<ContextTaskKind, 'auto'>;
  readonly task?: string;
  readonly relevantPackages?: readonly string[];
  readonly relevantModules?: readonly ContextModuleReference[];
  readonly relatedTests?: readonly string[];
  readonly affectedModules?: readonly ContextModuleReference[];
  readonly symbols?: readonly {
    file: string;
    name: string;
    kind: string;
    line: number;
    column: number;
  }[];
  readonly limitations?: readonly string[];
  /** Approximate JSON response size in tokens (chars/4 heuristic), not a model-specific tokenizer count. */
  readonly estimatedTokens?: number;
  readonly tokenEstimate?: ContextTokenEstimate;
  /** Findings affecting selected files; messages and configuration text are excluded. */
  readonly violations?: readonly {
    readonly ruleId: string;
    readonly severity: 'info' | 'warn' | 'error';
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly fingerprint: string;
  }[];
}

/** Fields guaranteed by the context builder, while legacy bundles remain valid. */
export interface BuiltContextBundle extends ContextBundle {
  readonly symbols: NonNullable<ContextBundle['symbols']>;
  readonly limitations: readonly string[];
  readonly estimatedTokens: number;
  readonly tokenEstimate: ContextTokenEstimate;
  readonly violations: NonNullable<ContextBundle['violations']>;
  readonly relevantPackages: readonly string[];
  readonly relevantModules: readonly ContextModuleReference[];
  readonly relatedTests: readonly string[];
  readonly affectedModules: readonly ContextModuleReference[];
}

export interface McpToolInputSchema {
  readonly type: 'object';
  readonly required?: readonly string[];
  readonly properties: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly inputSchema: McpToolInputSchema;
}

export interface AgentInstructionSyncPlan {
  readonly root: string;
  readonly targetFile: 'AGENTS.md';
  readonly sections: readonly {
    readonly id: string;
    readonly title: string;
    readonly body: string;
  }[];
  readonly architecturePreset?: string;
  readonly enforcedRules: readonly string[];
}

export interface AgentSkillGenerationSpec {
  readonly name: string;
  readonly description: string;
  readonly packageScope?: string;
  readonly constraints: readonly string[];
  readonly verificationCommand: string;
}

export interface PostModificationViolationSummary {
  readonly ruleId: string;
  readonly severity: 'info' | 'warn' | 'error';
  readonly fingerprint: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface PostModificationValidationReport {
  readonly root: string;
  readonly modifiedFiles: readonly string[];
  readonly summary: {
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
    readonly total: number;
    readonly passed: boolean;
  };
  readonly introducedViolations: readonly PostModificationViolationSummary[];
  readonly accepted: boolean;
}
