import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const cli = path.resolve('packages/cli/dist/index.js');
const tempDirs: string[] = [];

function createTempProject(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-cli-prog-'));
  tempDirs.push(root);
  mkdirSync(path.join(root, 'src', 'features', 'a'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'features', 'b'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'cli-prog-fixture', type: 'module' }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'archweave.config.json'),
    JSON.stringify({
      schemaVersion: 1,
      architecture: { preset: 'feature-based' },
      rules: { 'no-cross-feature-imports': 'error' },
    }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'features', 'a', 'index.ts'),
    'export const a = 1;\n',
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'features', 'b', 'index.ts'),
    'export const b = 2;\n',
    'utf8',
  );
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI progress options and structured human output', () => {
  it('supports --no-progress before and after subcommands while preserving pure JSON stdout', () => {
    const root = createTempProject();

    const human = spawnSync(
      process.execPath,
      [cli, 'check', root, '--no-progress'],
      { encoding: 'utf8' },
    );
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain('ArchWeave · Architecture Check');
    expect(human.stdout).toContain('Workspace');
    expect(human.stdout).toContain('Files analyzed:');
    expect(human.stdout).toContain('Architecture');
    expect(human.stdout).toContain('Diagnostics');
    expect(human.stdout).toContain('Analysis');

    const globalNoProgress = spawnSync(
      process.execPath,
      [cli, '--no-progress', 'check', root],
      { encoding: 'utf8' },
    );
    expect(globalNoProgress.status, globalNoProgress.stderr).toBe(0);
    expect(globalNoProgress.stdout).toContain('ArchWeave · Architecture Check');

    const jsonRun = spawnSync(
      process.execPath,
      [cli, 'check', root, '--json'],
      { encoding: 'utf8' },
    );
    expect(jsonRun.status, jsonRun.stderr).toBe(0);
    expect(jsonRun.stderr).toBe('');
    const parsed = JSON.parse(jsonRun.stdout);
    expect(parsed.passed).toBe(true);
    expect(parsed.summary.errors).toBe(0);
  });

  it('surfaces violations cleanly in human-readable check output', () => {
    const root = createTempProject();
    writeFileSync(
      path.join(root, 'src', 'features', 'a', 'index.ts'),
      "import { b } from '../b/index.js';\nexport const a = b;\n",
      'utf8',
    );

    const failed = spawnSync(
      process.execPath,
      [cli, 'check', root, '--no-progress'],
      { encoding: 'utf8' },
    );
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('Violations');
    expect(failed.stdout).toContain('no-cross-feature-imports');
    expect(failed.stdout).toContain('Status:');
    expect(failed.stdout).toContain('failed');
  });
});
