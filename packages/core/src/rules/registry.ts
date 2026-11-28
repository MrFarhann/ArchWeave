import type {
  FrameworkAdapter,
  FrameworkAdapterRegistry,
} from '../frameworks/index.js';
import { BUILTIN_ARCHITECTURE_RULES } from './builtin.js';
import type {
  ArchitectureRule,
  RuleExplanation,
  RuleSummary,
} from './types.js';

/** Explicit, non-global registry of architecture rules (built-in, custom, and adapter-provided). */
export class RuleRegistry {
  readonly #rules = new Map<string, ArchitectureRule>();

  constructor(rules: readonly ArchitectureRule[] = []) {
    for (const rule of rules) this.register(rule);
  }

  register(rule: ArchitectureRule): void {
    const id = rule.id.trim();
    if (!id) throw new Error('Rule id must not be empty');
    if (this.#rules.has(id)) {
      throw new Error(`Rule already registered: ${id}`);
    }
    this.#rules.set(id, rule);
  }

  registerFromAdapter(adapter: FrameworkAdapter): void {
    if (adapter.rules) {
      for (const rule of adapter.rules) this.register(rule);
    }
    if (adapter.createRules) {
      for (const rule of adapter.createRules()) this.register(rule);
    }
  }

  registerFromAdapterRegistry(registry: FrameworkAdapterRegistry): void {
    for (const rule of registry.rules()) {
      if (!this.#rules.has(rule.id)) this.register(rule);
    }
  }

  has(id: string): boolean {
    return this.#rules.has(id);
  }

  get(id: string): ArchitectureRule | undefined {
    return this.#rules.get(id);
  }

  all(): readonly ArchitectureRule[] {
    return [...this.#rules.values()].sort((a, b) =>
      a.id.localeCompare(b.id, 'en'),
    );
  }

  list(): RuleSummary[] {
    return this.all().map((rule) => ({
      id: rule.id,
      description: rule.description,
      category: rule.category,
      defaultSeverity: rule.defaultSeverity,
      ...(rule.framework ? { framework: rule.framework } : {}),
    }));
  }

  explain(id: string): RuleExplanation | undefined {
    const rule = this.#rules.get(id);
    if (!rule) return undefined;
    return {
      id: rule.id,
      description: rule.description,
      category: rule.category,
      defaultSeverity: rule.defaultSeverity,
      ...(rule.framework ? { framework: rule.framework } : {}),
      schema: rule.schema,
      docs: rule.docs,
    };
  }
}

/** Create an isolated registry pre-populated with all built-in architecture rules and optional adapter rules. */
export function createDefaultRuleRegistry(
  adapterRegistry?: FrameworkAdapterRegistry,
): RuleRegistry {
  const registry = new RuleRegistry(BUILTIN_ARCHITECTURE_RULES);
  if (adapterRegistry) registry.registerFromAdapterRegistry(adapterRegistry);
  return registry;
}
