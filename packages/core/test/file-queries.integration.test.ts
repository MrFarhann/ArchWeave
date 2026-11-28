import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
  it('accepts workspace directory aliases and rejects symlinks escaping the workspace', async () => {
    const temporary = realpathSync.native(
      mkdtempSync(path.join(os.tmpdir(), 'archweave-query-links-')),
    );
    const workspace = path.join(temporary, 'workspace');
    const alias = path.join(temporary, 'workspace-alias');
    const outside = path.join(temporary, 'outside');
    try {
      mkdirSync(workspace);
      mkdirSync(outside);
      writeFileSync(path.join(workspace, 'a.ts'), "import './b';");
      writeFileSync(path.join(workspace, 'b.ts'), 'export const value = 1;');
      writeFileSync(
        path.join(outside, 'secret.ts'),
        'export const secret = 1;',
      );
      // Junctions are usable without elevated file-symlink privileges on Windows.
      symlinkSync(workspace, alias, 'junction');
      symlinkSync(outside, path.join(workspace, 'escape'), 'junction');
      const analysis = await analyzeWorkspace(workspace);
      const graph = buildWorkspaceGraph(analysis);
      const aliasedFile = path.join(alias, 'b.ts');
      expect(
        queryFileDependencies(
          graph,
          analysis.root,
          aliasedFile,
          'dependents',
        ).items.map((item) => item.file),
      ).toEqual(['a.ts']);
      expect(
        queryFileDependencies(
          graph,
          alias,
          path.join(workspace, 'b.ts'),
          'dependents',
        ).items.map((item) => item.file),
      ).toEqual(['a.ts']);
      expect(() =>
        queryFileDependencies(
          graph,
          workspace,
          path.join(workspace, 'escape', 'secret.ts'),
          'dependents',
        ),
      ).toThrow('inside the workspace');
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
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
