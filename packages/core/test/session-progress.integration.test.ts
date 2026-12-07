import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AnalysisSession,
  checkWorkspace,
  type AnalysisProgressEvent,
  type AnalysisStage,
} from '../src/index.js';

const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-progress-'));
  tempDirs.push(root);
  mkdirSync(path.join(root, 'src', 'features', 'a'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'features', 'b'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'progress-fixture', type: 'module' }),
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
    path.join(root, 'src', 'features', 'b', 'index.ts'),
    'export const secretMarkerToken = "SECRET_SOURCE_TEXT_DO_NOT_LEAK";\n',
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'features', 'a', 'index.ts'),
    "import { secretMarkerToken } from '../b/index.js';\nexport const value = secretMarkerToken;\n",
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

describe('Core progress reporting', () => {
  it('emits real analysis stages without changing results or leaking paths/source text', async () => {
    const root = createTempWorkspace();
    const baselineReport = await checkWorkspace(root);

    const directEvents: AnalysisProgressEvent[] = [];
    const observedReport = await checkWorkspace(root, {
      onProgress: (event) => directEvents.push(event),
    });

    expect(observedReport.analysis.files).toEqual(
      baselineReport.analysis.files,
    );
    expect(observedReport.analysis.edges).toEqual(
      baselineReport.analysis.edges,
    );
    expect(observedReport.check.violations).toEqual(
      baselineReport.check.violations,
    );

    const expectedDirectStages: AnalysisStage[] = [
      'workspace-discovery',
      'source-parsing',
      'dependency-resolution',
      'graph-construction',
      'architecture-classification',
      'rule-evaluation',
    ];
    for (const stage of expectedDirectStages) {
      expect(
        directEvents.some(
          (event) => event.type === 'stage-start' && event.stage === stage,
        ),
      ).toBe(true);
      expect(
        directEvents.some(
          (event) => event.type === 'stage-complete' && event.stage === stage,
        ),
      ).toBe(true);
    }

    const parseUpdates = directEvents.filter(
      (event) => event.type === 'progress' && event.stage === 'source-parsing',
    );
    expect(parseUpdates.length).toBeGreaterThan(0);
    expect(parseUpdates[parseUpdates.length - 1]).toMatchObject({
      completed: 2,
      total: 2,
    });

    const serialized = JSON.stringify(directEvents);
    expect(serialized).not.toContain('SECRET_SOURCE_TEXT_DO_NOT_LEAK');
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain('src/features/a/index.ts');
  });

  it('ignores callback errors and reports session stages without duplicating concurrent events', async () => {
    const root = createTempWorkspace();
    const throwingSession = new AnalysisSession(root, {
      onProgress: () => {
        throw new Error('progress consumer failed');
      },
    });
    const safeSnapshot = await throwingSession.getSnapshot();
    expect(safeSnapshot.complete).toBe(true);
    expect(safeSnapshot.report.check.violations.length).toBeGreaterThan(0);

    const sessionEvents: AnalysisProgressEvent[] = [];
    const caller1Events: AnalysisProgressEvent[] = [];
    const caller2Events: AnalysisProgressEvent[] = [];
    const sharedSession = new AnalysisSession(
      root,
      {},
      {
        onProgress: (event) => sessionEvents.push(event),
      },
    );

    const [first, second] = await Promise.all([
      sharedSession.getSnapshot({
        onProgress: (event) => caller1Events.push(event),
      }),
      sharedSession.getSnapshot({
        onProgress: (event) => caller2Events.push(event),
      }),
    ]);

    expect(first.report).toEqual(second.report);
    expect(first.report).not.toBe(second.report);

    // Every stage starts and completes at most once for the shared in-flight run.
    const startsByStage = new Map<AnalysisStage, number>();
    for (const event of sessionEvents) {
      if (event.type === 'stage-start') {
        startsByStage.set(
          event.stage,
          (startsByStage.get(event.stage) ?? 0) + 1,
        );
      }
    }
    expect(startsByStage.get('input-tracking')).toBe(1);
    expect(startsByStage.get('cache-verification')).toBe(1);
    expect(startsByStage.get('source-parsing')).toBe(1);
    expect(startsByStage.get('freshness-verification')).toBe(1);
    expect(caller1Events.length).toBeGreaterThan(0);

    // Caller 2 joins the same in-flight run without spawning a duplicate parse.
    const caller2ParseStarts = caller2Events.filter(
      (event) =>
        event.type === 'stage-start' && event.stage === 'source-parsing',
    );
    expect(caller2ParseStarts.length).toBeLessThanOrEqual(1);

    // Unchanged reuse checks freshness only and does not re-emit parsing stages.
    const reuseEvents: AnalysisProgressEvent[] = [];
    const reused = await sharedSession.getSnapshot({
      onProgress: (event) => reuseEvents.push(event),
    });
    expect(reused.freshness).toBe('fresh');
    expect(reuseEvents.map((e) => `${e.type}:${e.stage}`)).toEqual([
      'stage-start:freshness-verification',
      'stage-complete:freshness-verification',
    ]);
  });
});
