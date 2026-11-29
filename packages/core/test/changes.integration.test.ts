import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { createBaseline, writeBaseline } from '../src/baseline/index.js';
import { validateModifiedWorkspace } from '../src/changes/index.js';

const roots: string[] = [];
function git(root: string, args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      '-c',
      'user.name=Test User',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
}
async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'archweave-git-'));
  roots.push(root);
  git(root, ['init', '-q']);
  await mkdir(path.join(root, 'src'));
  await writeFile(
    path.join(root, 'src', 'dep.ts'),
    'export const value = 1;\n',
  );
  await writeFile(
    path.join(root, 'src', 'main.ts'),
    "import { value } from './dep.js';\nexport const result = value;\n",
  );
  await writeFile(path.join(root, 'src', 'old.ts'), 'export const old = 1;\n');
  await writeFile(
    path.join(root, 'src', 'gone.ts'),
    'export const gone = 1;\n',
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'initial']);
  return root;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('Git-aware validation', () => {
  it('redacts sensitive key names and both sides of a sensitive rename', async () => {
    const root = await fixture();
    git(root, ['mv', 'src/old.ts', '.git-credentials']);
    const keyNames = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'];
    for (const name of keyNames) {
      await writeFile(path.join(root, name), 'private-material');
    }
    const result = await validateModifiedWorkspace(root);
    expect(result.redactedChanges).toBe(5);
    expect(
      result.changes.some((change) => change.path === '.git-credentials'),
    ).toBe(false);
    expect(
      result.changes.some((change) => change.previousPath === 'src/old.ts'),
    ).toBe(false);
    for (const name of ['.git-credentials', ...keyNames, 'private-material']) {
      expect(JSON.stringify(result)).not.toContain(name);
    }
    expect(result.changesFullyAssessed).toBe(false);
    expect(result.accepted).toBeNull();
  });

  it('reports modified, deleted, renamed, and untracked paths, redacts secrets, and finds dependents', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      'export const value = 2;\n',
    );
    await unlink(path.join(root, 'src', 'gone.ts'));
    git(root, ['mv', 'src/old.ts', 'src/new.ts']);
    await writeFile(
      path.join(root, 'src', 'new file.ts'),
      'export const created = true;\n',
    );
    await writeFile(path.join(root, '.env.local'), 'PASSWORD=secret');
    await writeFile(path.join(root, 'private.pem'), 'private key');
    const result = await validateModifiedWorkspace(root);
    expect(result.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'src/dep.ts' }),
        expect.objectContaining({ path: 'src/gone.ts' }),
        expect.objectContaining({
          path: 'src/new.ts',
          previousPath: 'src/old.ts',
        }),
        expect.objectContaining({ path: 'src/new file.ts', status: '??' }),
      ]),
    );
    expect(result.affectedDependents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          changedFile: 'src/dep.ts',
          file: 'src/main.ts',
        }),
      ]),
    );
    expect(result.redactedChanges).toBe(2);
    expect(JSON.stringify(result)).not.toContain('.env.local');
    expect(JSON.stringify(result)).not.toContain('private.pem');
    expect(result.introducedViolations).toBeNull();
    expect(result.introducedComparison).toBe('unavailable');
    expect(result.accepted).toBeNull();
    expect(result.limitations.join(' ')).toContain('Deleted');
  });

  it('selects staged changes independently of unstaged and untracked changes', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, 'src', 'staged.ts'),
      'export const staged = 1;\n',
    );
    git(root, ['add', 'src/staged.ts']);
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      'export const value = 2;\n',
    );
    await writeFile(
      path.join(root, 'src', 'untracked.ts'),
      'export const untracked = 1;\n',
    );
    const result = await validateModifiedWorkspace(root, { mode: 'staged' });
    expect(result.changes).toEqual([{ path: 'src/staged.ts', status: 'A' }]);
    expect(result.limitations.join(' ')).toContain(
      'Staged content was not analyzed',
    );
    expect(result.accepted).toBeNull();
  });

  it('selects current changes relative to a verified commit, includes untracked files, and rejects unsafe refs', async () => {
    const root = await fixture();
    const sha = git(root, ['rev-parse', 'HEAD']).trim();
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      'export const value = 2;\n',
    );
    await writeFile(
      path.join(root, 'src', 'untracked.ts'),
      'export const untracked = 1;\n',
    );
    const result = await validateModifiedWorkspace(root, {
      mode: 'base',
      baseRef: 'HEAD',
    });
    expect(result.baseCommit).toBe(sha);
    expect(result.modifiedFiles).toEqual(
      expect.arrayContaining(['src/dep.ts', 'src/untracked.ts']),
    );
    await expect(
      validateModifiedWorkspace(root, { mode: 'base', baseRef: '--help' }),
    ).rejects.toThrow('reference');
    await expect(
      validateModifiedWorkspace(path.join(root, 'src')),
    ).rejects.toThrow('Git repository root');
  });

  it('only reports new violations relative to a compatible, complete architecture baseline', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
    );
    const initial = await checkWorkspace(root);
    await writeBaseline(root, createBaseline(initial.check));
    await writeFile(
      path.join(root, 'src', 'main.ts'),
      "import './missing.js';\n",
    );
    const result = await validateModifiedWorkspace(root, { useBaseline: true });
    expect(result.introducedComparison).toBe('baseline');
    expect(result.introducedViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: 'no-unresolved-imports' }),
      ]),
    );
    expect(result.accepted).toBe(false);
    expect(result.limitations.join(' ')).toContain(
      'not the selected Git commit',
    );
    await writeFile(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'warn' },
      }),
    );
    const incompatible = await validateModifiedWorkspace(root, {
      useBaseline: true,
    });
    expect(incompatible.introducedViolations).toBeNull();
    expect(incompatible.accepted).toBe(false);
  });

  it('does not accept a syntactically malformed changed file against a clean baseline', async () => {
    const root = await fixture();
    const initial = await checkWorkspace(root);
    await writeBaseline(root, createBaseline(initial.check));
    await writeFile(
      path.join(root, 'src', 'main.ts'),
      'export const broken = ;\n',
    );
    const result = await validateModifiedWorkspace(root, { useBaseline: true });
    expect(result.report.analysis.diagnostics).toContainEqual(
      expect.objectContaining({
        file: 'src/main.ts',
        category: 'incomplete',
        message: expect.any(String),
      }),
    );
    expect(result.analysisComplete).toBe(false);
    expect(result.introducedViolations).toBeNull();
    expect(result.accepted).not.toBe(true);
    expect(result.summary.passed).toBe(false);
  });

  it.each(['redacted', 'deleted', 'renamed', 'undiscovered'] as const)(
    'keeps acceptance unknown when a %s change is not fully represented in the current graph',
    async (kind) => {
      const root = await fixture();
      await writeFile(
        path.join(root, '.git', 'info', 'exclude'),
        '/.archweave/\n',
      );
      const initial = await checkWorkspace(root);
      await writeBaseline(root, createBaseline(initial.check));
      if (kind === 'redacted')
        await writeFile(path.join(root, '.env.local'), 'PRIVATE=secret');
      if (kind === 'deleted') await unlink(path.join(root, 'src', 'gone.ts'));
      if (kind === 'renamed') git(root, ['mv', 'src/old.ts', 'src/renamed.ts']);
      if (kind === 'undiscovered')
        await writeFile(path.join(root, 'notes.txt'), 'untracked metadata');
      const result = await validateModifiedWorkspace(root, {
        useBaseline: true,
      });
      expect(result.report.baselineComparison?.summary.passed).toBe(true);
      expect(result.changesFullyAssessed).toBe(false);
      expect(result.accepted).toBeNull();
      expect(result.limitations.join(' ')).toContain(
        'Not all selected changes',
      );
    },
  );

  it('accepts a complete clean baseline comparison but still fails on a known new error when another path is redacted', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, '.git', 'info', 'exclude'),
      '/.archweave/\n',
    );
    await writeFile(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
    );
    git(root, ['add', 'archweave.config.json']);
    git(root, ['commit', '-q', '-m', 'configure validation']);
    const initial = await checkWorkspace(root);
    await writeBaseline(root, createBaseline(initial.check));
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      'export const value = 2;\n',
    );
    const clean = await validateModifiedWorkspace(root, { useBaseline: true });
    expect(clean.changesFullyAssessed).toBe(true);
    expect(clean.accepted).toBe(true);
    await writeFile(path.join(root, '.env.local'), 'PRIVATE=secret');
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      "import './missing.js';\nexport const value = 2;\n",
    );
    const failed = await validateModifiedWorkspace(root, { useBaseline: true });
    expect(failed.changesFullyAssessed).toBe(false);
    expect(failed.accepted).toBe(false);
    expect(failed.introducedViolations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: 'no-unresolved-imports' }),
      ]),
    );
  });

  it('does not accept when Gitlink contents are unassessed or a Gitlink is deleted', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, '.git', 'info', 'exclude'),
      '/.archweave/\n',
    );
    const sha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, [
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${sha},vendor/sub`,
    ]);
    git(root, ['commit', '-q', '-m', 'add gitlink']);
    const initial = await checkWorkspace(root);
    await writeBaseline(root, createBaseline(initial.check));
    const indexed = await validateModifiedWorkspace(root, {
      useBaseline: true,
    });
    expect(indexed.submodulesPresent).toBe(true);
    expect(indexed.changesFullyAssessed).toBe(false);
    expect(indexed.accepted).toBeNull();
    expect(indexed.limitations.join(' ')).toContain('submodule contents');
    git(root, ['update-index', '--force-remove', 'vendor/sub']);
    const removed = await validateModifiedWorkspace(root, {
      useBaseline: true,
    });
    expect(removed.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'vendor/sub' })]),
    );
    expect(removed.changesFullyAssessed).toBe(false);
    expect(removed.accepted).toBeNull();
  });

  it('labels shared session reports as potentially stale and never accepts on their basis', async () => {
    const root = await fixture();
    const report = await checkWorkspace(root);
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      'export const value = 9;\n',
    );
    const result = await validateModifiedWorkspace(root, {
      existingReport: report,
    });
    expect(result.modifiedFiles).toContain('src/dep.ts');
    expect(result.analysisFreshness).toBe('session-snapshot');
    expect(result.accepted).toBeNull();
    expect(result.limitations.join(' ')).toContain('prior session snapshot');
    await expect(
      validateModifiedWorkspace(root, {
        existingReport: report,
        useBaseline: true,
      }),
    ).rejects.toThrow('refresh');
  });

  it('separates current violations in changed files from those in their static dependents', async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, 'archweave.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
    );
    await writeFile(
      path.join(root, 'src', 'main.ts'),
      "import { value } from './dep.js';\nimport './existing-missing.js';\nexport const result = value;\n",
    );
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'configure rules']);
    await writeFile(
      path.join(root, 'src', 'dep.ts'),
      "import './new-missing.js';\nexport const value = 2;\n",
    );
    const result = await validateModifiedWorkspace(root);
    expect(result.violationsAffectingChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'changed-file',
          relatedChangedFiles: ['src/dep.ts'],
          violation: expect.objectContaining({ file: 'src/dep.ts' }),
        }),
        expect.objectContaining({
          reason: 'static-dependent',
          relatedChangedFiles: ['src/dep.ts'],
          violation: expect.objectContaining({ file: 'src/main.ts' }),
        }),
      ]),
    );
    expect(result.introducedViolations).toBeNull();
  });
});
