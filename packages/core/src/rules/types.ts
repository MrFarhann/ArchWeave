import type { GraphSnapshot } from '../graph/index.js';
import type { ProjectAnalysis } from '../analysis-types.js';
import type {
  ClassificationContext,
  EffectiveArchitectureModel,
} from '../architecture/types.js';
import type { Workspace } from '../workspace/index.js';

export const RULE_SEVERITIES = ['off', 'info', 'warn', 'error'] as const;
export type RuleSeverity = (typeof RULE_SEVERITIES)[number];

export type RuleCategory =
  | 'dependencies'
  | 'boundaries'
  | 'naming'
  | 'complexity'
  | 'framework';

export type RuleConfigEntry =
  | RuleSeverity
  | readonly [RuleSeverity, Record<string, unknown>]
  | {
      severity: RuleSeverity;
      options?: Record<string, unknown>;
    };

export interface RuleOptionPropertySchema {
  type: 'boolean' | 'number' | 'integer' | 'string' | 'array' | 'object';
  description: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  enum?: readonly (string | number | boolean)[];
}

export interface RuleOptionSchema {
  type: 'object';
  additionalProperties?: boolean;
  properties: Readonly<Record<string, RuleOptionPropertySchema>>;
}

export interface RuleDocumentation {
  summary: string;
  rationale: string;
  validExamples?: readonly string[];
  invalidExamples?: readonly string[];
}

export interface RuleEvidence {
  file: string;
  line?: number;
  column?: number;
  target?: string;
  specifier?: string;
  edgeKind?: string;
  dependencyKind?: 'runtime' | 'type' | 'unknown';
  paths?: string[][];
  details?: Readonly<Record<string, unknown>>;
}

export interface RuleDraftViolation {
  file: string;
  line: number;
  column: number;
  target?: string;
  message: string;
  remediation: string;
  evidence: RuleEvidence;
  fingerprintKey?: string;
}

export interface RuleViolation extends RuleDraftViolation {
  ruleId: string;
  severity: Exclude<RuleSeverity, 'off'>;
  fingerprint: string;
}

export interface RuleEvaluationContext<TOptions = unknown> {
  analysis: ProjectAnalysis;
  graph: GraphSnapshot;
  workspace: Workspace;
  model: EffectiveArchitectureModel;
  classification: ClassificationContext;
  options: TOptions;
  /** Files where this rule is active (excluding files overridden to 'off'). */
  activeFiles: ReadonlySet<string>;
}

export interface TypedArchitectureRule<TOptions = Record<string, unknown>> {
  readonly id: string;
  readonly description: string;
  readonly category: RuleCategory;
  readonly defaultSeverity: RuleSeverity;
  readonly framework?: string;
  readonly schema: RuleOptionSchema;
  readonly docs: RuleDocumentation;
  validateOptions(options: unknown): TOptions;
  evaluate(context: RuleEvaluationContext<TOptions>): RuleDraftViolation[];
}

export type ArchitectureRule = TypedArchitectureRule<unknown>;

export function defineArchitectureRule<TOptions>(
  rule: TypedArchitectureRule<TOptions>,
): ArchitectureRule {
  return {
    id: rule.id,
    description: rule.description,
    category: rule.category,
    defaultSeverity: rule.defaultSeverity,
    ...(rule.framework ? { framework: rule.framework } : {}),
    schema: rule.schema,
    docs: rule.docs,
    validateOptions: (options: unknown) => rule.validateOptions(options),
    evaluate: (context: RuleEvaluationContext<unknown>) =>
      rule.evaluate(context as RuleEvaluationContext<TOptions>),
  };
}

export interface RuleSummary {
  id: string;
  description: string;
  category: RuleCategory;
  defaultSeverity: RuleSeverity;
  framework?: string;
}

export interface RuleExplanation extends RuleSummary {
  schema: RuleOptionSchema;
  docs: RuleDocumentation;
}

export interface ArchitectureCheckSummary {
  errors: number;
  warnings: number;
  info: number;
  total: number;
  passed: boolean;
}

export interface ArchitectureCheckResult {
  schemaVersion: 1;
  root: string;
  configDigest: string;
  preset?: string;
  activeRules: string[];
  violations: RuleViolation[];
  summary: ArchitectureCheckSummary;
}
