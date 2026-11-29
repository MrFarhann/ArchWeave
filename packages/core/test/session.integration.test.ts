import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnalysisSession } from '../src/session/index.js';

describe('workspace analysis session', () => {
  it('coalesces refreshes and labels cached data unverified until explicitly refreshed', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-session-'));
    try {
      writeFileSync(path.join(root, 'first.ts'), 'export const first = 1;');
      const session = new AnalysisSession(root);
      const [first, concurrent] = await Promise.all([
        session.refresh(),
        session.refresh(),
      ]);
      expect(first.report).toBe(concurrent.report);
      expect(first.freshness).toBe('freshly-analyzed');
      expect(first.complete).toBe(true);
      writeFileSync(path.join(root, 'second.ts'), 'export const second = 2;');
      const cached = await session.getSnapshot();
      expect(cached.freshness).toBe('not-verified');
      expect(cached.report.analysis.files).not.toContain('second.ts');
      const refreshed = await session.refresh();
      expect(refreshed.report.analysis.files).toContain('second.ts');
      expect(refreshed.freshness).toBe('freshly-analyzed');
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
