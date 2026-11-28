import { describe, expect, it } from 'vitest';
import {
  FrameworkAdapterRegistry,
  type FrameworkAdapter,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '../src/index.js';

describe('framework adapter registry', () => {
  it('composes language adapters independently for each package', () => {
    const registry = createDefaultAdapterRegistry();
    const both = registry.select({
      root: 'apps/site',
      files: ['src/view.tsx', 'src/index.js', 'src/view.tsx', 'tsconfig.json'],
      manifest: { devDependencies: { typescript: '^5.8.0' } },
    });
    expect(both.map(({ detection }) => detection.adapter)).toEqual([
      'javascript',
      'typescript',
    ]);
    expect(both[0]?.files).toEqual(['src/index.js']);
    expect(both[1]?.files).toEqual(['src/view.tsx']);
    expect(both[1]?.detection.versionConstraint).toBe('^5.8.0');
    expect(
      registry
        .select({ root: 'packages/shared', files: ['src/index.ts'] })
        .map((item) => item.detection.adapter),
    ).toEqual(['typescript']);
  });

  it('supports third-party adapters and rejects duplicate identifiers', () => {
    const adapter: FrameworkAdapter = {
      id: 'custom',
      detect: () => ({
        adapter: 'custom',
        confidence: 'high',
        evidence: [{ kind: 'configuration', value: 'custom.json' }],
      }),
      discoverFiles: () => ['z.custom', 'a.custom'],
    };
    const registry = new FrameworkAdapterRegistry([adapter]);
    expect(registry.select({ root: '.', files: [] })[0]?.files).toEqual([
      'a.custom',
      'z.custom',
    ]);
    expect(() => registry.register(adapter)).toThrow(
      'Adapter already registered',
    );
  });

  it('does not infer JavaScript from unrelated file names and distinguishes a version constraint from an installed version', () => {
    const selected = createDefaultAdapterRegistry().select({
      root: '.',
      files: ['README.md'],
      manifest: { devDependencies: { typescript: '~5.0' } },
    });
    expect(selected.map((item) => item.detection.adapter)).toEqual([
      'typescript',
    ]);
    expect(selected[0]?.detection).toMatchObject({
      confidence: 'medium',
      versionConstraint: '~5.0',
    });
    expect(selected[0]?.files).toEqual([]);
  });
});
