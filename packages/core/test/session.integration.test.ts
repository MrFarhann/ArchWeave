import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AnalysisSession } from '../src/session/index.js';
import { FrameworkAdapterRegistry } from '../src/frameworks/index.js';
import { readBaseline } from '../src/baseline/index.js';
import { readProjectConfig } from '../src/config/index.js';
import { TimingCollector } from '../src/performance.js';

describe('workspace analysis session', () => {
  it('coalesces refreshes, verifies unchanged inputs, and refreshes additions', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      const session = new AnalysisSession(root);
      const [first, concurrent] = await Promise.all([
        session.refresh(),
        session.refresh(),
      ]);
      expect(first.report).toEqual(concurrent.report);
      expect(first.report).not.toBe(concurrent.report);
      expect(first.freshness).toBe('freshly-analyzed');
      expect(first.complete).toBe(true);
      const unchanged = await session.getSnapshot();
      expect(unchanged.freshness).toBe('fresh');
      expect(unchanged.report).toEqual(first.report);
      writeFileSync(path.join(root, 'second.ts'), 'export const second = 2;');
      const cached = await session.getSnapshot();
      expect(cached.freshness).toBe('freshly-analyzed');
      expect(cached.report.analysis.files).toContain('second.ts');
      const refreshed = await session.refresh();
      expect(refreshed.report.analysis.files).toContain('second.ts');
      expect(refreshed.freshness).toBe('freshly-analyzed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('isolates cached and concurrent reports from caller mutation', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      const session = new AnalysisSession(root);
      const [first, concurrent] = await Promise.all([
        session.refresh(),
        session.refresh(),
      ]);
      first.report.analysis.files.length = 0;
      first.report.check.summary.passed = false;
      expect(concurrent.report.analysis.files).toEqual(['first.ts']);
      const later = await session.getSnapshot();
      expect(later.freshness).toBe('fresh');
      expect(later.report.analysis.files).toEqual(['first.ts']);
      expect(later.report.check.summary.passed).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('projects a verified overview without cloning or exposing the cached report', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-overview-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      const timings = new TimingCollector();
      const measure = vi.spyOn(timings, 'measure');
      const session = new AnalysisSession(root, { timings });
      const [initial, overview] = await Promise.all([
        session.refresh(),
        session.getOverview(),
      ]);
      expect(overview.freshness).toBe('freshly-analyzed');
      expect(overview.files).toBe(initial.report.analysis.files.length);
      expect(overview.violations).toEqual(initial.report.check.summary);
      overview.violations.total = 12345;
      (overview.execution.fallbackReasons as string[]).push('mutated');

      measure.mockClear();
      const unchanged = await session.getOverview();
      expect(unchanged.freshness).toBe('fresh');
      expect(unchanged.execution.analysisMode).toBe('reused');
      expect(unchanged.violations.total).toBe(
        initial.report.check.summary.total,
      );
      expect(unchanged.execution.fallbackReasons).toEqual([]);
      expect(
        measure.mock.calls.some(([stage]) => stage === 'reportCloning'),
      ).toBe(false);

      writeFileSync(path.join(root, 'second.ts'), 'export const second = 2;');
      const changed = await session.getOverview();
      expect(changed.freshness).toBe('freshly-analyzed');
      expect(changed.files).toBe(2);
      expect(changed.files).toBe(
        (await session.getSnapshot()).report.analysis.files.length,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('verifies unrelated oversized files and notices shrinking source into the readable range', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      const large = Buffer.alloc(4 * 1024 * 1024 + 1);
      writeFileSync(path.join(root, 'asset.bin'), large);
      writeFileSync(path.join(root, 'large.ts'), large);
      const session = new AnalysisSession(root);
      const first = await session.getSnapshot();
      expect(first.freshness).toBe('freshly-analyzed');
      expect(first.complete).toBe(false);
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      writeFileSync(path.join(root, 'large.ts'), 'export const available = 1;');
      const after = await session.getSnapshot();
      expect(after.freshness).toBe('freshly-analyzed');
      expect(after.complete).toBe(true);
      expect(after.report.analysis.files).toContain('large.ts');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('detects same-size source edits with restored timestamps, renames and deletions', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      const source = path.join(root, 'first.ts');
      writeFileSync(source, 'export const first = 1;');
      const session = new AnalysisSession(root);
      const original = await session.getSnapshot();
      const timestamp = statSync(source);
      writeFileSync(source, 'export const first = 2;');
      utimesSync(source, timestamp.atime, timestamp.mtime);
      const edited = await session.getSnapshot();
      expect(edited.freshness).toBe('freshly-analyzed');
      expect(edited.report).not.toBe(original.report);
      renameSync(source, path.join(root, 'renamed.ts'));
      expect((await session.getSnapshot()).report.analysis.files).toEqual([
        'renamed.ts',
      ]);
      rmSync(path.join(root, 'renamed.ts'));
      expect((await session.getSnapshot()).report.analysis.files).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('does not verify an analysis when an adapter observes a changing workspace', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      let changed = false;
      const adapters = new FrameworkAdapterRegistry([
        {
          id: 'test',
          detect() {
            if (!changed) {
              changed = true;
              writeFileSync(
                path.join(root, 'added.ts'),
                'export const added = 1;',
              );
            }
            return undefined;
          },
          discoverFiles: () => [],
        },
      ]);
      const session = new AnalysisSession(
        root,
        { adapterRegistry: adapters },
        { registriesAreStable: true },
      );
      expect((await session.refresh()).freshness).toBe('not-verified');
      const retried = await session.getSnapshot();
      expect(retried.freshness).toBe('freshly-analyzed');
      expect(retried.report.analysis.files).toContain('added.ts');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('reuses a changed-query discovery sample while still checking after analysis', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      const file = path.join(root, 'first.ts');
      writeFileSync(file, 'export const first = 1;');
      let changeDuringAnalysis = false;
      const adapters = new FrameworkAdapterRegistry([
        {
          id: 'test-race',
          detect() {
            if (changeDuringAnalysis) {
              changeDuringAnalysis = false;
              writeFileSync(file, 'export const first = 4;');
            }
            return undefined;
          },
          discoverFiles: () => [],
        },
      ]);
      const timings = new TimingCollector();
      const measure = vi.spyOn(timings, 'measure');
      const session = new AnalysisSession(
        root,
        { adapterRegistry: adapters, timings },
        { registriesAreStable: true },
      );
      await session.getSnapshot();
      measure.mockClear();

      writeFileSync(file, 'export const first = 2;');
      const changed = await session.getSnapshot();
      expect(changed.freshness).toBe('freshly-analyzed');
      expect(
        measure.mock.calls.filter(
          ([stage]) => stage === 'discoveryFingerprint',
        ),
      ).toHaveLength(2);

      measure.mockClear();
      writeFileSync(file, 'export const first = 3;');
      changeDuringAnalysis = true;
      expect((await session.getSnapshot()).freshness).toBe('not-verified');
      expect(
        measure.mock.calls.filter(
          ([stage]) => stage === 'discoveryFingerprint',
        ),
      ).toHaveLength(2);
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('refreshes when manifests, ignores or extensionless explicit configuration change', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'package.json'), '{"name":"before"}');
      writeFileSync(path.join(root, 'policy'), '{"schemaVersion":1}');
      writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;');
      const session = new AnalysisSession(root, { configFile: 'policy' });
      const initial = await session.getSnapshot();
      writeFileSync(path.join(root, 'package.json'), '{"name":"after"}');
      const manifest = await session.getSnapshot();
      expect(manifest.report).not.toBe(initial.report);
      expect(manifest.report.workspace.packages[0]?.name).toBe('after');
      writeFileSync(path.join(root, '.gitignore'), 'a.ts\n');
      expect((await session.getSnapshot()).report.analysis.files).toEqual([]);
      writeFileSync(
        path.join(root, 'policy'),
        '{"schemaVersion":1,"exclude":["*.ts"]}',
      );
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('does not read sensitive paths through configuration, baselines, or TypeScript extends', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      mkdirSync(path.join(root, '.git'));
      writeFileSync(
        path.join(root, '.git', 'policy.json'),
        '{"compilerOptions":{}}',
      );
      writeFileSync(path.join(root, 'credentials.json'), '{"schemaVersion":1}');
      await expect(
        readProjectConfig(root, { configFile: '.git/policy.json' }),
      ).rejects.toThrow();
      await expect(
        readProjectConfig(root, { configFile: 'credentials.json' }),
      ).rejects.toThrow();
      await expect(readBaseline(root, '.git/policy.json')).rejects.toThrow();
      await expect(readBaseline(root, 'credentials.json')).rejects.toThrow();
      writeFileSync(
        path.join(root, 'tsconfig.json'),
        '{"extends":"./.git/policy.json"}',
      );
      writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;');
      const result = await new AnalysisSession(root).getSnapshot();
      expect(result.complete).toBe(false);
      expect(result.report.analysis.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ category: 'incomplete' }),
        ]),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('does not certify caller-supplied mutable registries without an attestation', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;');
      const session = new AnalysisSession(root, {
        adapterRegistry: new FrameworkAdapterRegistry(),
      });
      expect((await session.refresh()).freshness).toBe('not-verified');
      expect((await session.getSnapshot()).freshness).toBe('not-verified');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('invalidates cached data when refresh fails', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      const session = new AnalysisSession(root);
      await session.refresh();
      writeFileSync(path.join(root, 'archweave.config.json'), '{ invalid');
      await expect(session.refresh()).rejects.toThrow();
      await expect(session.getSnapshot()).rejects.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('marks scans with skipped inputs incomplete', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(
        path.join(root, 'large.ts'),
        'x'.repeat(2 * 1024 * 1024 + 1),
      );
      const snapshot = await new AnalysisSession(root).refresh();
      expect(snapshot.complete).toBe(false);
      expect(snapshot.report.analysis.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ category: 'incomplete' }),
        ]),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
