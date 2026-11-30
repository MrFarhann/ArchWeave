import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnalysisSession } from '../src/session/index.js';
import { FrameworkAdapterRegistry } from '../src/frameworks/index.js';

describe('verified input manifest', () => {
  it('binds an isolated, immutable and explicitly incomplete inventory to a verified generation', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-manifest-'));
    try {
      writeFileSync(
        path.join(root, 'index.ts'),
        "import './missing'; export const secret = 1;",
      );
      writeFileSync(path.join(root, '.env'), 'private-content');
      const session = new AnalysisSession(root);
      const first = await session.getSnapshot();
      const manifest = first.inputManifest;
      expect(first.freshness).toBe('freshly-analyzed');
      expect(manifest).toMatchObject({ schemaVersion: 1, complete: false });
      expect(manifest?.analysisGeneration).toBeTruthy();
      expect(manifest?.inputs).toContainEqual(
        expect.objectContaining({
          path: 'index.ts',
          kind: 'content',
          state: 'present',
          fingerprint: expect.any(String),
        }),
      );
      expect(manifest?.inputs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: expect.stringContaining('missing'),
            state: 'missing',
            fingerprint: null,
          }),
        ]),
      );
      expect(JSON.stringify(manifest)).not.toContain('private-content');
      expect(JSON.stringify(manifest)).not.toContain('export const secret');
      expect(JSON.stringify(manifest)).not.toContain('.env');
      expect(Object.isFrozen(manifest)).toBe(true);
      expect(Object.isFrozen(manifest?.inputs)).toBe(true);
      expect(Object.isFrozen(manifest?.inputs[0])).toBe(true);
      const same = await session.getSnapshot();
      expect(same.freshness).toBe('fresh');
      expect(same.inputManifest).toEqual(manifest);
      writeFileSync(path.join(root, 'index.ts'), 'export const changed = 2;');
      const changed = await session.getSnapshot();
      expect(changed.freshness).toBe('freshly-analyzed');
      expect(changed.inputManifest?.analysisGeneration).not.toBe(
        manifest?.analysisGeneration,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not provide a verified manifest when registry inputs are not attested', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-unverified-'));
    try {
      writeFileSync(path.join(root, 'index.ts'), 'export const value = 1;');
      const snapshot = await new AnalysisSession(root, {
        adapterRegistry: new FrameworkAdapterRegistry(),
      }).getSnapshot();
      expect(snapshot.freshness).toBe('not-verified');
      expect(snapshot.inputManifest).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
