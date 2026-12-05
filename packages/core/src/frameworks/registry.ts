import type { ArchitectureRule } from '../rules/types.js';
import type {
  FrameworkAdapter,
  FrameworkDetection,
  FrameworkPackage,
} from './adapter.js';

export interface SelectedAdapter {
  readonly adapter: FrameworkAdapter;
  readonly detection: FrameworkDetection;
  readonly files: readonly string[];
}

/** A registry is explicit and scoped to its owner; it has no global mutable state. */
export class FrameworkAdapterRegistry {
  readonly #adapters = new Map<string, FrameworkAdapter>();

  constructor(adapters: readonly FrameworkAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: FrameworkAdapter): void {
    if (!adapter.id.trim()) throw new Error('Adapter id must not be empty');
    if (this.#adapters.has(adapter.id))
      throw new Error(`Adapter already registered: ${adapter.id}`);
    this.#adapters.set(adapter.id, adapter);
  }

  /** Select every matching adapter independently, preserving registration order. */
  select(project: FrameworkPackage): readonly SelectedAdapter[] {
    const selected: SelectedAdapter[] = [];
    for (const adapter of this.#adapters.values()) {
      const detection = adapter.detect(project);
      if (!detection) continue;
      if (detection.adapter !== adapter.id) {
        throw new Error(
          `Adapter ${adapter.id} returned detection for ${detection.adapter}`,
        );
      }
      selected.push({
        adapter,
        detection,
        files: [...new Set(adapter.discoverFiles(project))].sort(),
      });
    }
    return selected;
  }

  /** List all registered adapter identifiers deterministically. */
  ids(): readonly string[] {
    return [...this.#adapters.keys()].sort((a, b) => a.localeCompare(b, 'en'));
  }

  /** Collect all framework-specific rules contributed by registered adapters. */
  rules(): readonly ArchitectureRule[] {
    const collected: ArchitectureRule[] = [];
    for (const adapter of this.#adapters.values()) {
      if (adapter.rules) collected.push(...adapter.rules);
      if (adapter.createRules) collected.push(...adapter.createRules());
    }
    return collected;
  }
}
