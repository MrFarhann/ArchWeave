import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeWorkspace } from '../src/analysis-service.js';
import { buildWorkspaceGraph } from '../src/graph/build.js';
import { queryFileDependencies } from '../src/graph/queries.js';

const root = path.resolve('fixtures/typescript');
describe('file dependency queries', () => {
  it('returns explainable paths in both directions and respects depth and type filters', async () => {
    const result = await analyzeWorkspace(root);
    const graph = buildWorkspaceGraph(result);
    const dependencies = queryFileDependencies(
      graph,
      root,
      'src/index.ts',
      'dependencies',
      1,
    );
    expect(dependencies.items.map((item) => item.file)).toContain(
      'src/domain/customer.ts',
    );
    const runtime = queryFileDependencies(
      graph,
      root,
      'src/index.ts',
      'dependencies',
      1,
      'runtime',
    );
    expect(runtime.items.map((item) => item.file)).not.toContain(
      'src/domain/customer.ts',
    );
    const impact = queryFileDependencies(
      graph,
      root,
      'src/greeting.ts',
      'dependents',
      2,
    );
    const index = impact.items.find((item) => item.file === 'src/index.ts');
    expect(index?.path.nodes.map((node) => node.key)).toEqual([
      'src/index.ts',
      'src/greeting.ts',
    ]);
    expect(() =>
      queryFileDependencies(graph, root, '../outside.ts', 'dependencies'),
    ).toThrow();
    expect(() =>
      queryFileDependencies(graph, root, 'src/index.ts', 'dependencies', 101),
    ).toThrow();
  });
  it('distinguishes type-only cycles from runtime cycles', async () => {
    const directory = mkdtempSync(
      path.join(os.tmpdir(), 'archweave-type-cycle-'),
    );
    try {
      writeFileSync(
        path.join(directory, 'a.ts'),
        "import type { B } from './b'; export interface A { b: B }",
      );
      writeFileSync(
        path.join(directory, 'b.ts'),
        "import type { A } from './a'; export interface B { a: A }",
      );
      const analysis = await analyzeWorkspace(directory);
      expect(analysis.cycles).toEqual([['a.ts', 'b.ts']]);
      expect(analysis.runtimeCycles).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('offers structured CLI results and errors for unknown paths', () => {
    const cli = path.resolve('packages/cli/dist/index.js');
    const run = spawnSync(
      process.execPath,
      [cli, 'impact', 'src/greeting.ts', root, '--depth', '2', '--json'],
      { encoding: 'utf8' },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(
      JSON.parse(run.stdout).items.map((item: { file: string }) => item.file),
    ).toContain('src/index.ts');
    const missing = spawnSync(
      process.execPath,
      [cli, 'dependencies', '../outside.ts', root, '--json'],
      { encoding: 'utf8' },
    );
    expect(missing.status).toBe(2);
  });
});
