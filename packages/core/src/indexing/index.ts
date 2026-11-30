/** A file or resolution probe observed by an analysis. Missing inputs have a null digest. */
export interface IndexedInput {
  path: string;
  digest: string | null;
}

/** Dependencies point from an analyzed source file to each input it depends on. */
export interface IndexedDependency {
  from: string;
  to: string;
}

export interface InvalidationPlan {
  added: string[];
  removed: string[];
  changed: string[];
  invalidated: string[];
  /** This planner is conservative; it does not itself establish semantic completeness. */
  requiresFullAnalysis: boolean;
  fallbackReasons: string[];
}

/**
 * Calculate transitive reverse dependencies from two complete input inventories.
 * A missing probe is represented explicitly, so its transition to a file is a
 * change. A caller must not reuse analysis unless every input and semantic
 * dependency has been captured; otherwise the plan requires a full analysis.
 */
export function planInvalidation(options: {
  previous: readonly IndexedInput[];
  current: readonly IndexedInput[];
  dependencies: readonly IndexedDependency[];
  complete: boolean;
  policyChanged?: boolean;
}): InvalidationPlan {
  const map = (inputs: readonly IndexedInput[]) => {
    const result = new Map<string, string | null>();
    for (const input of inputs) {
      if (!input.path || result.has(input.path))
        throw new Error('Input inventory contains an empty or duplicate path');
      result.set(input.path, input.digest);
    }
    return result;
  };
  const previous = map(options.previous);
  const current = map(options.current);
  const added = [...current.keys()]
    .filter((file) => !previous.has(file))
    .sort();
  const removed = [...previous.keys()]
    .filter((file) => !current.has(file))
    .sort();
  const changed = [...current.keys()]
    .filter(
      (file) => previous.has(file) && previous.get(file) !== current.get(file),
    )
    .sort();
  const reverse = new Map<string, Set<string>>();
  for (const dependency of options.dependencies) {
    if (!dependency.from || !dependency.to)
      throw new Error('Dependency paths must not be empty');
    const dependents = reverse.get(dependency.to) ?? new Set<string>();
    dependents.add(dependency.from);
    reverse.set(dependency.to, dependents);
  }
  const invalidated = new Set([...added, ...removed, ...changed]);
  const queue = [...invalidated];
  for (let i = 0; i < queue.length; i++) {
    for (const dependent of reverse.get(queue[i]) ?? []) {
      if (!invalidated.has(dependent)) {
        invalidated.add(dependent);
        queue.push(dependent);
      }
    }
  }
  const fallbackReasons = [
    ...(!options.complete
      ? ['Input or semantic dependency inventory is incomplete']
      : []),
    ...(options.policyChanged ? ['Architecture policy changed'] : []),
  ];
  return {
    added,
    removed,
    changed,
    invalidated: [...invalidated].sort(),
    requiresFullAnalysis: fallbackReasons.length > 0,
    fallbackReasons,
  };
}
