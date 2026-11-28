import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import {
  compareBaseline,
  createBaseline,
  readBaseline,
  writeBaseline,
} from '../src/baseline/index.js';

const temporaryRoots: string[] = [];
function tempDir(prefix = 'archweave-baseline-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

afterEach(() => {
  for (const dir of temporaryRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('baseline system and fingerprint stability', () => {
  it('keeps fingerprints stable across unrelated line shifts and distinguishes existing, new, resolved, and stale entries', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: { preset: 'feature-based' },
      }),
      'src/features/a/index.ts':
        "import { b } from '../b/index.js';\nexport const a = b;\n",
      'src/features/b/index.ts': 'export const b = 1;\n',
      'src/shared/utils.ts':
        "import { a } from '../features/a/index.js';\nexport const s = a;\n",
    });

    const initial = await checkWorkspace(dir);
    expect(initial.check.summary.errors).toBe(2);
    const baseline = createBaseline(initial.check);
    await writeBaseline(dir, baseline);

    // Insert 25 lines of comments above the existing import in src/features/a/index.ts
    writeFiles(dir, {
      'src/features/a/index.ts': `${'// unrelated comment\n'.repeat(25)}import { b } from '../b/index.js';\nexport const a = b;\n`,
      // Resolve the violation in src/shared/utils.ts
      'src/shared/utils.ts': 'export const s = 42;\n',
    });

    const afterLineShift = await checkWorkspace(dir, { useBaseline: true });
    expect(afterLineShift.baselineComparison?.summary.existing).toBe(1);
    expect(afterLineShift.baselineComparison?.summary.new).toBe(0);
    expect(afterLineShift.baselineComparison?.summary.resolved).toBe(1);
    expect(afterLineShift.baselineComparison?.summary.passed).toBe(true);

    // Introduce a brand new blocking violation
    writeFiles(dir, {
      'src/features/b/index.ts':
        "import { a } from '../a/index.js';\nexport const b = a;\n",
    });

    const withNew = await checkWorkspace(dir, { useBaseline: true });
    expect(withNew.baselineComparison?.summary.newErrors).toBeGreaterThan(0);
    expect(withNew.baselineComparison?.summary.passed).toBe(false);

    // Delete file to produce a stale baseline entry, and change config to verify compatibility warning
    rmSync(path.join(dir, 'src/features/a/index.ts'));
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: { preset: 'feature-based' },
        rules: { 'no-deep-imports': 'warn' },
      }),
    });
    const afterChange = await checkWorkspace(dir, { useBaseline: true });
    expect(afterChange.baselineComparison?.compatibility.compatible).toBe(
      false,
    );
    expect(afterChange.baselineComparison?.stale.length).toBeGreaterThan(0);
    expect(
      compareBaseline(afterChange.check, baseline).compatibility.configChanged,
    ).toBe(true);
  });

  it('rejects symlinked or workspace-escaping baseline paths', async () => {
    const parent = tempDir('archweave-base-sec-');
    const workspace = path.join(parent, 'ws');
    const outside = path.join(parent, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    writeFiles(workspace, {
      'archweave.config.json': JSON.stringify({ schemaVersion: 1 }),
      'src/index.ts': 'export const ok = 1;\n',
    });
    symlinkSync(outside, path.join(workspace, 'escape-dir'), 'junction');

    const report = await checkWorkspace(workspace);
    const baseline = createBaseline(report.check);

    await expect(
      writeBaseline(workspace, baseline, '../outside.json'),
    ).rejects.toThrow('Invalid baseline path');
    await expect(
      writeBaseline(workspace, baseline, 'escape-dir/baseline.json'),
    ).rejects.toThrow('symlinked');
    await expect(readBaseline(workspace, '.env.baseline.json')).rejects.toThrow(
      '.env',
    );
  });
});
