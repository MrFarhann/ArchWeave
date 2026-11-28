import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const cli = path.resolve('packages/cli/dist/index.js');
const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'archweave-cli-'));
  roots.push(dir);
  return dir;
}
function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}
afterEach(() => {
  for (const directory of roots.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('CLI project commands', () => {
  it('initializes once and refuses to overwrite existing configuration', () => {
    const dir = root();
    writeFileSync(path.join(dir, 'index.ts'), 'export const hello = 1;');
    const first = run('init', dir, '--json');
    expect(first.status, first.stderr).toBe(0);
    expect(realpathSync.native(JSON.parse(first.stdout).config)).toBe(
      realpathSync.native(path.join(dir, 'archweave.config.json')),
    );
    const saved = readFileSync(path.join(dir, 'archweave.config.json'), 'utf8');
    const second = run('init', dir, '--json');
    expect(second.status).toBe(2);
    expect(readFileSync(path.join(dir, 'archweave.config.json'), 'utf8')).toBe(
      saved,
    );
    const doctor = run('doctor', dir, '--json');
    expect(doctor.status, doctor.stderr).toBe(0);
    expect(JSON.parse(doctor.stdout).files).toBe(1);
    const search = run('search', 'hell', dir, '--json');
    expect(search.status, search.stderr).toBe(0);
    expect(JSON.parse(search.stdout).symbols[0].name).toBe('hello');
  });
  it('returns exit code 2 with structured diagnostics for incomplete scans', () => {
    const dir = root();
    writeFileSync(path.join(dir, 'huge.ts'), 'x'.repeat(2 * 1024 * 1024 + 1));
    const scan = run('scan', dir, '--json');
    expect(scan.status).toBe(2);
    expect(JSON.parse(scan.stdout).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'incomplete', file: 'huge.ts' }),
      ]),
    );
  });
  it('returns exit code 2 for malformed config and unknown commands', () => {
    const dir = root();
    writeFileSync(path.join(dir, 'archweave.config.json'), '{bad');
    expect(run('scan', dir, '--json').status).toBe(2);
    expect(run('not-a-command').status).toBe(2);
    expect(run('--help').status).toBe(0);
  });
});
