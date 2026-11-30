import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AnalysisSession } from '../src/session/index.js';
import {
  compareArchitectureSnapshots,
  createArchitectureSnapshot,
  validateArchitectureSnapshot,
} from '../src/snapshots/index.js';
import {
  listArchitectureSnapshots,
  readArchitectureSnapshot,
  writeArchitectureSnapshot,
} from '../src/snapshots/storage.js';

const roots: string[] = [];
function fixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-snapshot-'));
  roots.push(root);
  return root;
}
function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it('captures deterministic evidence and compares real graph and public API changes', async () => {
  const root = fixture();
  write(
    root,
    'archweave.config.json',
    JSON.stringify({
      schemaVersion: 1,
      architecture: {
        modules: {
          a: { pattern: 'src/a/**', publicApi: ['index.ts'] },
          b: { pattern: 'src/b/**', publicApi: ['index.ts'] },
        },
      },
      rules: { 'no-unresolved-imports': 'error' },
    }),
  );
  write(
    root,
    'src/a/index.ts',
    "import { b } from '../b/index.js';\nexport const a = b;\n",
  );
  write(root, 'src/b/index.ts', 'export const b = 1;\n');
  const session = new AnalysisSession(root);
  const first = await session.getSnapshot();
  expect(first.freshness).toBe('freshly-analyzed');
  const old = createArchitectureSnapshot(first, {
    sourceFingerprint: 'a'.repeat(64),
  });
  expect(
    createArchitectureSnapshot(first, { sourceFingerprint: 'a'.repeat(64) }),
  ).toEqual(old);
  expect(old.crossModuleDependencies).toContainEqual([
    'src/a/index.ts',
    'src/b/index.ts',
    'import',
  ]);
  expect(old.publicApi).toContainEqual(['src/b/index.ts', 'b', 'named', false]);
  expect(validateArchitectureSnapshot(JSON.parse(JSON.stringify(old)))).toEqual(
    old,
  );
  write(
    root,
    'src/b/index.ts',
    "import { a } from '../a/index.js';\nexport const b = a;\nexport const added = 1;\n",
  );
  const current = createArchitectureSnapshot(await session.getSnapshot(), {
    sourceFingerprint: 'b'.repeat(64),
  });
  const result = compareArchitectureSnapshots(old, current);
  expect(result.sourceChanged).toBe(true);
  expect(result.configChanged).toBe(false);
  expect(result.attribution).toBe('unknown');
  expect(result.crossModuleDependencies.added).toContainEqual([
    'src/b/index.ts',
    'src/a/index.ts',
    'import',
  ]);
  expect(result.cycles.added).toContainEqual([
    'src/a/index.ts',
    'src/b/index.ts',
  ]);
  expect(result.publicApi.added).toContainEqual([
    'src/b/index.ts',
    'added',
    'named',
    false,
  ]);
});

it('refuses unverified, incomplete, foreign, malformed, or tampered snapshots', async () => {
  const root = fixture();
  write(root, 'src/index.ts', 'export const value = 1;\n');
  const session = new AnalysisSession(root);
  const verified = await session.getSnapshot();
  const options = { sourceFingerprint: 'a'.repeat(64) };
  expect(() =>
    createArchitectureSnapshot(
      { ...verified, freshness: 'not-verified' },
      options,
    ),
  ).toThrow('unverified');
  expect(() =>
    createArchitectureSnapshot(verified, { sourceFingerprint: 'not-a-digest' }),
  ).toThrow('fingerprint');
  const snapshot = createArchitectureSnapshot(verified, options);
  expect(() =>
    validateArchitectureSnapshot({ ...snapshot, schemaVersion: 2 }),
  ).toThrow('schema');
  expect(() =>
    validateArchitectureSnapshot({
      ...snapshot,
      sourceFingerprint: 'b'.repeat(64),
    }),
  ).toThrow('integrity');
  expect(() =>
    validateArchitectureSnapshot({
      ...snapshot,
      classifications: [['invalid']],
    }),
  ).toThrow('data');
  const { id: _id, ...payload } = snapshot;
  const otherVersionPayload = { ...payload, analyzerVersion: '999.0.0' };
  const otherVersion = {
    ...otherVersionPayload,
    id: `snapshot:${createHash('sha256').update(JSON.stringify(otherVersionPayload)).digest('hex')}`,
  };
  expect(() => compareArchitectureSnapshots(snapshot, otherVersion)).toThrow(
    'analyzer versions differ',
  );
  const incomplete = createArchitectureSnapshot(
    { ...verified, complete: false },
    options,
  );
  expect(() => compareArchitectureSnapshots(snapshot, incomplete)).toThrow(
    'incomplete',
  );
  const otherRoot = fixture();
  write(otherRoot, 'src/index.ts', 'export const value = 1;\n');
  const other = createArchitectureSnapshot(
    await new AnalysisSession(otherRoot).getSnapshot(),
    options,
  );
  expect(() => compareArchitectureSnapshots(snapshot, other)).toThrow(
    'identities differ',
  );
});

it('reports policy changes separately without asserting their cause', async () => {
  const root = fixture();
  write(root, 'src/index.ts', "import './missing';\n");
  const session = new AnalysisSession(root);
  const before = createArchitectureSnapshot(await session.getSnapshot(), {
    sourceFingerprint: 'a'.repeat(64),
  });
  write(
    root,
    'archweave.config.json',
    JSON.stringify({
      schemaVersion: 1,
      rules: { 'no-unresolved-imports': 'error' },
    }),
  );
  const after = createArchitectureSnapshot(await session.getSnapshot(), {
    sourceFingerprint: 'a'.repeat(64),
  });
  const changes = compareArchitectureSnapshots(before, after);
  expect(changes.configChanged).toBe(true);
  expect(changes.sourceChanged).toBe(false);
  expect(changes.attribution).toBe('unknown');
  expect(changes.violations.added).toHaveLength(1);
  expect(changes.warnings.join(' ')).toContain('Policy configuration changed');
});

it('publishes immutable snapshots concurrently and rejects corrupt storage', async () => {
  const root = fixture();
  write(root, 'src/index.ts', 'export const value = 1;\n');
  const snapshot = createArchitectureSnapshot(
    await new AnalysisSession(root).getSnapshot(),
    { sourceFingerprint: 'a'.repeat(64) },
  );
  const locations = await Promise.all([
    writeArchitectureSnapshot(root, snapshot),
    writeArchitectureSnapshot(root, snapshot),
  ]);
  expect(locations[0]).toBe(locations[1]);
  expect(await readArchitectureSnapshot(root, snapshot.id)).toEqual(snapshot);
  expect(await listArchitectureSnapshots(root)).toEqual([snapshot]);
  await expect(
    readArchitectureSnapshot(root, '../baseline.json'),
  ).rejects.toThrow('identifier');
  writeFileSync(locations[0], '{}');
  await expect(readArchitectureSnapshot(root, snapshot.id)).rejects.toThrow(
    'schema',
  );
  await expect(listArchitectureSnapshots(root)).rejects.toThrow('schema');
});

it('refuses snapshot storage through a symlinked directory', async () => {
  const root = fixture();
  const outside = fixture();
  write(root, 'src/index.ts', 'export const value = 1;\n');
  const snapshot = createArchitectureSnapshot(
    await new AnalysisSession(root).getSnapshot(),
    { sourceFingerprint: 'a'.repeat(64) },
  );
  symlinkSync(outside, path.join(root, '.archweave'), 'junction');
  await expect(writeArchitectureSnapshot(root, snapshot)).rejects.toThrow(
    'symlink',
  );
});
