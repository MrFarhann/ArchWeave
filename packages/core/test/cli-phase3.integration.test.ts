import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const cli = path.resolve('packages/cli/dist/index.js');
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

describe('Phase 3 CLI integration', () => {
  it('returns bounded task context as JSON from the real scanner', () => {
    const result = run(
      'context',
      'customer',
      path.resolve('fixtures/typescript'),
      '--max-files',
      '2',
      '--json',
    );
    expect(result.status, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.files.length).toBeGreaterThan(0);
    expect(data.files.length).toBeLessThanOrEqual(2);
    expect(
      data.files.some((entry: { file: string }) =>
        entry.file.includes('customer'),
      ),
    ).toBe(true);
    expect(data.limitations.length).toBeGreaterThan(0);
    const weighted = run(
      'context',
      'customer',
      path.resolve('fixtures/typescript'),
      '--ranking-weights',
      '{"path":0}',
      '--json',
    );
    expect(weighted.status, weighted.stderr).toBe(0);
    const depth = run(
      'context',
      'customer',
      path.resolve('fixtures/typescript'),
      '--depth',
      '2',
      '--json',
    );
    expect(depth.status, depth.stderr).toBe(0);
    const excessiveDepth = run(
      'context',
      'customer',
      path.resolve('fixtures/typescript'),
      '--depth',
      '6',
      '--json',
    );
    expect(excessiveDepth.status).toBe(2);
    const invalid = run(
      'context',
      'customer',
      path.resolve('fixtures/typescript'),
      '--ranking-weights',
      '{"unknown":1}',
      '--json',
    );
    expect(invalid.status).toBe(2);
  }, 30000);
  it('suggests a candidate in an existing configured module', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-cli-location-'));
    try {
      mkdirSync(path.join(root, 'src', 'services'), { recursive: true });
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'fixture' }),
      );
      writeFileSync(
        path.join(root, 'archweave.config.json'),
        JSON.stringify({
          schemaVersion: 1,
          architecture: { modules: { services: 'src/services/**' } },
        }),
      );
      writeFileSync(
        path.join(root, 'src', 'services', 'order-service.ts'),
        'export const order = 1;',
      );
      const result = run(
        'suggest-location',
        root,
        '--package',
        '.',
        '--module',
        'services',
        '--entity-type',
        'service',
        '--name',
        'payment-service',
        '--json',
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).suggestions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: 'src/services/payment-service.ts',
            exists: false,
          }),
        ]),
      );
      expect(
        existsSync(path.join(root, 'src', 'services', 'payment-service.ts')),
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('reports Git changes without claiming Git-introduced violations', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-cli-git-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
    try {
      git('init');
      writeFileSync(path.join(root, 'index.ts'), 'export const value = 1;');
      writeFileSync(
        path.join(root, 'archweave.config.json'),
        JSON.stringify({
          schemaVersion: 1,
          rules: { 'no-unresolved-imports': 'error' },
        }),
      );
      git('add', '.');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-m',
        'initial',
      );
      writeFileSync(
        path.join(root, 'index.ts'),
        "import './missing';\nexport const value = 2;",
      );
      writeFileSync(path.join(root, 'new.ts'), 'export const added = 1;');
      const changed = run('check', root, '--changed', '--json');
      expect(changed.status, changed.stderr).toBe(1);
      const data = JSON.parse(changed.stdout);
      expect(data.changeValidation.modifiedFiles).toContain('index.ts');
      expect(data.changeValidation.modifiedFiles).toContain('new.ts');
      expect(data.changeValidation.introducedViolations).toBeNull();
      expect(data.changeValidation.violationsAffectingChanges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: 'changed-file',
            violation: expect.objectContaining({
              ruleId: 'no-unresolved-imports',
            }),
          }),
        ]),
      );
      git('add', 'index.ts');
      const staged = run('check', root, '--staged', '--json');
      expect(staged.status, staged.stderr).toBe(1);
      expect(
        JSON.parse(staged.stdout).changeValidation.modifiedFiles,
      ).toContain('index.ts');
      const base = run('check', root, '--base', 'HEAD', '--json');
      expect(base.status, base.stderr).toBe(1);
      expect(
        JSON.parse(base.stdout).changeValidation.introducedComparison,
      ).toBe('unavailable');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
  it('previews and applies managed agent files without replacing user text', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-cli-agents-'));
    try {
      const target = path.join(root, 'AGENTS.md');
      writeFileSync(target, '# Existing user guidance\n');
      writeFileSync(
        path.join(root, 'source.ts'),
        'export const source = true;',
      );
      const preview = run('agents', 'sync', root, '--dry-run', '--json');
      expect(preview.status, preview.stderr).toBe(0);
      expect(
        JSON.parse(preview.stdout).changes.some(
          (item: { changed: boolean }) => item.changed,
        ),
      ).toBe(true);
      expect(readFileSync(target, 'utf8')).toBe('# Existing user guidance\n');
      expect(existsSync(path.join(root, '.agents'))).toBe(false);
      const applied = run('agents', 'sync', root, '--json');
      expect(applied.status, applied.stderr).toBe(0);
      expect(readFileSync(target, 'utf8')).toContain(
        '# Existing user guidance',
      );
      expect(
        existsSync(
          path.join(root, '.agents', 'skills', 'archweave', 'SKILL.md'),
        ),
      ).toBe(true);
      const again = run('agents', 'sync', root, '--dry-run', '--json');
      expect(again.status, again.stderr).toBe(0);
      expect(
        JSON.parse(again.stdout).changes.every(
          (item: { changed: boolean }) => !item.changed,
        ),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});
