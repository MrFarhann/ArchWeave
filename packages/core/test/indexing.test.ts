import { describe, expect, it } from 'vitest';
import { planInvalidation } from '../src/indexing/index.js';

describe('invalidation planning', () => {
  it('propagates a newly resolved input through transitive dependents and cycles', () => {
    const plan = planInvalidation({
      previous: [
        { path: 'missing.d.ts', digest: null },
        { path: 'a.ts', digest: 'a' },
      ],
      current: [
        { path: 'missing.d.ts', digest: 'now-present' },
        { path: 'a.ts', digest: 'a' },
      ],
      dependencies: [
        { from: 'a.ts', to: 'missing.d.ts' },
        { from: 'b.ts', to: 'a.ts' },
        { from: 'a.ts', to: 'b.ts' },
      ],
      complete: true,
    });
    expect(plan.changed).toEqual(['missing.d.ts']);
    expect(plan.invalidated).toEqual(['a.ts', 'b.ts', 'missing.d.ts']);
    expect(plan.requiresFullAnalysis).toBe(false);
  });

  it('represents renames as an addition and deletion and falls back for uncertain inputs', () => {
    const plan = planInvalidation({
      previous: [{ path: 'old.ts', digest: 'same' }],
      current: [{ path: 'new.ts', digest: 'same' }],
      dependencies: [{ from: 'consumer.ts', to: 'old.ts' }],
      complete: false,
      policyChanged: true,
    });
    expect(plan.added).toEqual(['new.ts']);
    expect(plan.removed).toEqual(['old.ts']);
    expect(plan.invalidated).toEqual(['consumer.ts', 'new.ts', 'old.ts']);
    expect(plan.requiresFullAnalysis).toBe(true);
    expect(plan.fallbackReasons).toHaveLength(2);
  });

  it('rejects ambiguous inventories', () => {
    expect(() =>
      planInvalidation({
        previous: [
          { path: 'a', digest: '1' },
          { path: 'a', digest: '2' },
        ],
        current: [],
        dependencies: [],
        complete: true,
      }),
    ).toThrow('duplicate');
  });
});
