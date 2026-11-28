import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const cli = path.resolve('packages/cli/dist/index.js');
const roots: string[] = [];

function tempDir(prefix = 'archweave-cli-p2-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function runCli(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 2 CLI commands and exit codes', () => {
  it('supports rules list and rules explain in human and JSON modes', () => {
    const list = runCli('rules', 'list', '--json');
    expect(list.status, list.stderr).toBe(0);
    const listJson = JSON.parse(list.stdout);
    expect(listJson.rules.length).toBeGreaterThanOrEqual(13);
    expect(listJson.rules.map((r: { id: string }) => r.id)).toContain(
      'no-circular-dependencies',
    );

    const explain = runCli(
      'rules',
      'explain',
      'no-circular-dependencies',
      '--json',
    );
    expect(explain.status, explain.stderr).toBe(0);
    const explainJson = JSON.parse(explain.stdout);
    expect(explainJson.id).toBe('no-circular-dependencies');
    expect(explainJson.schema.properties).toHaveProperty('ignoreTypeOnly');

    const unknown = runCli('rules', 'explain', 'does-not-exist');
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('Unknown rule');
  });

  it('enforces exit codes 0, 1, 2 across check and baseline workflows with pure JSON stdout', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'src/features/a/index.ts':
        "import { b } from '../b/index.js'; export const a = b;\n",
      'src/features/b/index.ts': 'export const b = 1;\n',
    });

    // Non-interactive init with preset
    const init = runCli(
      'init',
      dir,
      '--preset',
      'feature-based',
      '--yes',
      '--json',
    );
    expect(init.status, init.stderr).toBe(0);
    const initJson = JSON.parse(init.stdout);
    expect(initJson.preset).toBe('feature-based');
    const saved = JSON.parse(
      readFileSync(path.join(dir, 'archweave.config.json'), 'utf8'),
    );
    expect(saved.architecture.preset).toBe('feature-based');

    // check fails with exit 1 on blocking violation and outputs valid JSON only on stdout
    const failedCheck = runCli('check', dir, '--json');
    expect(failedCheck.status).toBe(1);
    const failedJson = JSON.parse(failedCheck.stdout);
    expect(failedJson.passed).toBe(false);
    expect(failedJson.summary.errors).toBeGreaterThan(0);

    // baseline create writes baseline and check --baseline passes with exit 0
    const create = runCli('baseline', 'create', dir, '--json');
    expect(create.status, create.stderr).toBe(0);
    expect(JSON.parse(create.stdout).entries).toBeGreaterThan(0);

    const baselinedCheck = runCli('check', dir, '--baseline', '--json');
    expect(baselinedCheck.status, baselinedCheck.stderr).toBe(0);
    expect(JSON.parse(baselinedCheck.stdout).passed).toBe(true);

    const compare = runCli('baseline', 'compare', dir, '--json');
    expect(compare.status, compare.stderr).toBe(0);
    expect(JSON.parse(compare.stdout).summary.passed).toBe(true);

    // doctor reports config + baseline status
    const doctor = runCli('doctor', dir, '--json');
    expect(doctor.status, doctor.stderr).toBe(0);
    const doctorJson = JSON.parse(doctor.stdout);
    expect(doctorJson.configuration.valid).toBe(true);
    expect(doctorJson.configuration.preset).toBe('feature-based');
    expect(doctorJson.baseline.exists).toBe(true);
    expect(doctorJson.baseline.compatible).toBe(true);

    // Introduce new violation -> check --baseline and baseline compare fail with exit 1
    writeFiles(dir, {
      'src/shared/leak.ts':
        "import { a } from '../features/a/index.js'; export const x = a;\n",
    });
    expect(runCli('check', dir, '--baseline', '--json').status).toBe(1);
    expect(runCli('baseline', 'compare', dir, '--json').status).toBe(1);

    // Incomplete analysis returns exit code 2 on check
    writeFiles(dir, {
      'src/huge.ts': 'x'.repeat(2 * 1024 * 1024 + 1),
    });
    const incompleteCheck = runCli('check', dir, '--json');
    expect(incompleteCheck.status).toBe(2);
    expect(JSON.parse(incompleteCheck.stdout).passed).toBe(false);
  }, 15_000);

  it('returns exit code 2 when check --baseline has no baseline or config is invalid', () => {
    const dir = tempDir();
    writeFiles(dir, {
      'src/index.ts': 'export const ok = 1;\n',
    });
    expect(runCli('check', dir, '--baseline').status).toBe(2);

    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: { preset: 'unknown-preset' },
      }),
    });
    expect(runCli('check', dir).status).toBe(2);
  });
});
