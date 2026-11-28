/**
 * Phase 3 public contracts (MCP Server, Agent Context Engine, Agent Instructions/Skills).
 * Contracts only: implementations arrive in Phase 3 without empty placeholders.
 */

export interface ContextRetrievalRequest {
  readonly root: string;
  readonly targetFiles?: readonly string[];
  readonly query?: string;
  readonly maxTokens?: number;
  readonly maxFiles?: number;
  readonly includeTests?: boolean;
  readonly includeImpact?: boolean;
}

export interface ContextFileEntry {
  readonly file: string;
  readonly packagePath: string;
  readonly module?: string;
  readonly layer?: string;
  readonly feature?: string;
  readonly domain?: string;
  readonly isPublicApi: boolean;
  readonly relevanceReason: string;
  readonly score: number;
}

export interface ContextBundle {
  readonly schemaVersion: 1;
  readonly root: string;
  readonly files: readonly ContextFileEntry[];
  readonly boundaryConstraints: readonly string[];
  readonly truncated: boolean;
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
