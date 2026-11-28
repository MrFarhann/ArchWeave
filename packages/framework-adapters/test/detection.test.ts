import { describe, expect, it } from 'vitest';
import { FrameworkAdapterRegistry } from '@archweave/core';
import {
  frameworkDetectionAdapters,
  registerFrameworkDetectionAdapters,
} from '../src/index.js';

describe('framework detection adapters', () => {
  it.each([
    ['react', 'react', 'src/App.tsx'],
    ['nextjs', 'next', 'app/page.tsx'],
    ['vue', 'vue', 'src/App.vue'],
    ['nuxt', 'nuxt', 'pages/index.vue'],
    ['nestjs', '@nestjs/core', 'src/app.controller.ts'],
    ['angular', '@angular/core', 'src/app.component.ts'],
  ])('detects %s using manifest evidence', (id, dependency, file) => {
    const adapter = frameworkDetectionAdapters.find((item) => item.id === id);
    expect(adapter).toBeDefined();
    const project = {
      root: '.',
      files: [file],
      manifest: { dependencies: { [dependency]: '^1.0.0' } },
    };
    expect(adapter?.detect(project)).toMatchObject({
      adapter: id,
      versionConstraint: '^1.0.0',
      evidence: [{ kind: 'dependency', value: dependency }],
    });
    expect(adapter?.discoverFiles(project)).toEqual([file]);
    expect(adapter?.detect({ root: '.', files: [file] })).toBeUndefined();
  });

  it('selects all declared frameworks within one package without leaking to another', () => {
    const registry = new FrameworkAdapterRegistry();
    registerFrameworkDetectionAdapters(registry);
    expect(
      registry
        .select({
          root: 'apps/web',
          files: ['app/page.tsx'],
          manifest: { dependencies: { react: '^19', next: '^15' } },
        })
        .map((entry) => entry.adapter.id),
    ).toEqual(['react', 'nextjs']);
    expect(
      registry
        .select({
          root: 'apps/api',
          files: ['src/app.service.ts'],
          manifest: { dependencies: { '@nestjs/core': '^11' } },
        })
        .map((entry) => entry.adapter.id),
    ).toEqual(['nestjs']);
  });
});
