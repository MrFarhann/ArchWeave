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
  validateBaseline,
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
  it('fails baseline validation when the effective configuration changes', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\n",
    });
    const initial = await checkWorkspace(dir);
    const baseline = createBaseline(initial.check);
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error', 'no-deep-imports': 'warn' },
      }),
    });
    const changed = await checkWorkspace(dir);
    const comparison = compareBaseline(changed.check, baseline);
    expect(comparison.compatibility.compatible).toBe(false);
    expect(comparison.summary.passed).toBe(false);
  });

  it('does not allow a single baseline entry to suppress repeated current identities', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\n",
    });
    const initial = await checkWorkspace(dir);
    expect(initial.check.violations).toHaveLength(1);
    const baseline = createBaseline(initial.check);
    const current = {
      ...initial.check,
      violations: [...initial.check.violations, initial.check.violations[0]],
    };
    const comparison = compareBaseline(current, baseline);
    expect(comparison.summary.existing).toBe(1);
    expect(comparison.summary.newErrors).toBe(1);
    expect(comparison.summary.passed).toBe(false);
  });

  it('fails baseline validation when the source scan is incomplete', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({ schemaVersion: 1 }),
      'src/index.ts': 'export const ok = 1;\n',
    });
    const initial = await checkWorkspace(dir);
    await writeBaseline(dir, createBaseline(initial.check));
    writeFiles(dir, { 'src/oversized.ts': 'x'.repeat(2 * 1024 * 1024 + 1) });
    const report = await checkWorkspace(dir, { useBaseline: true });
    expect(
      report.analysis.diagnostics.some(
        (diagnostic) => diagnostic.category === 'incomplete',
      ),
    ).toBe(true);
    expect(report.baselineComparison?.summary.passed).toBe(false);
  });

  it('keeps repeated identical imports distinct across line shifts and detects added occurrences', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\nimport './missing';\n",
    });
    const initial = await checkWorkspace(dir);
    expect(initial.check.violations).toHaveLength(2);
    expect(
      new Set(
        initial.check.violations.map((violation) => violation.fingerprint),
      ).size,
    ).toBe(2);
    const baseline = createBaseline(initial.check);
    writeFiles(dir, {
      'src/index.ts':
        "// unrelated\nimport './missing';\nimport './missing';\n",
    });
    const shifted = await checkWorkspace(dir);
    expect(compareBaseline(shifted.check, baseline).summary).toMatchObject({
      existing: 2,
      new: 0,
      passed: true,
    });
    writeFiles(dir, {
      'src/index.ts':
        "// unrelated\nimport './missing';\nimport './missing';\nimport './missing';\n",
    });
    const added = await checkWorkspace(dir);
    expect(compareBaseline(added.check, baseline).summary).toMatchObject({
      existing: 2,
      newErrors: 1,
      passed: false,
    });
  });

  it('rejects duplicate stored fingerprints and never trusts mismatched entry identities', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\n",
    });
    const report = await checkWorkspace(dir);
    const baseline = createBaseline(report.check);
    expect(() =>
      validateBaseline({
        ...baseline,
        entries: [baseline.entries[0], baseline.entries[0]],
      }),
    ).toThrow('duplicate fingerprint');
    const forged = {
      ...baseline,
      entries: [{ ...baseline.entries[0], ruleId: 'different-rule' }],
    };
    expect(compareBaseline(report.check, forged).summary).toMatchObject({
      existing: 0,
      newErrors: 1,
      passed: false,
    });
  });

  it('rejects incompatible baseline schemas and missing configuration identity', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({ schemaVersion: 1 }),
      'src/index.ts': 'export const ok = 1;\n',
    });
    const report = await checkWorkspace(dir);
    const baseline = createBaseline(report.check);
    expect(() => validateBaseline({ ...baseline, schemaVersion: 2 })).toThrow(
      'Unsupported baseline schemaVersion',
    );
    expect(() => validateBaseline({ ...baseline, configDigest: '' })).toThrow(
      'missing configDigest',
    );
    expect(() =>
      compareBaseline(report.check, {
        ...baseline,
        schemaVersion: 2,
      } as unknown as typeof baseline),
    ).toThrow('Unsupported baseline schemaVersion');
    writeFiles(dir, {
      '.archweave/baseline.json': JSON.stringify({
        ...baseline,
        schemaVersion: 2,
      }),
    });
    await expect(checkWorkspace(dir, { useBaseline: true })).rejects.toThrow(
      'Unsupported baseline schemaVersion',
    );
  });

  it('does not claim unmatched entries are resolved when analysis is incomplete', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\n",
    });
    const first = await checkWorkspace(dir);
    const baseline = createBaseline(first.check);
    writeFiles(dir, { 'src/index.ts': 'export const ok = 1;\n' });
    const next = await checkWorkspace(dir);
    const comparison = compareBaseline(next.check, baseline, {
      analysisComplete: false,
    });
    expect(comparison.summary).toMatchObject({
      passed: false,
      resolved: 0,
      stale: 0,
      unverified: 1,
    });
    expect(comparison.unverified).toHaveLength(1);
  });

  it('treats a removed package manifest as stale rather than resolved', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing';\n",
    });
    const current = await checkWorkspace(dir);
    const baseline = createBaseline(current.check);
    baseline.entries[0] = {
      ...baseline.entries[0],
      file: 'packages/removed/package.json',
    };
    const noViolations = { ...current.check, violations: [] };
    const comparison = compareBaseline(noViolations, baseline, {
      knownFiles: new Set(current.analysis.candidateFiles),
    });
    expect(comparison.summary).toMatchObject({ resolved: 0, stale: 1 });
  });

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
