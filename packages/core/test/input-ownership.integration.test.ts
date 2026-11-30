import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { AnalysisSession } from '../src/session/index.js';

it('records source owners for shared and missing module resolution probes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-ownership-'));
  try {
    writeFileSync(
      path.join(root, 'a.ts'),
      "import './shared'; import './missing';\n",
    );
    writeFileSync(path.join(root, 'b.ts'), "import './shared';\n");
    writeFileSync(path.join(root, 'shared.ts'), 'export const value = 1;\n');
    const snapshot = await new AnalysisSession(root).getSnapshot();
    expect(snapshot.freshness).toBe('freshly-analyzed');
    const inputs = snapshot.inputManifest?.inputs ?? [];
    expect(inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'shared.ts',
          owners: expect.arrayContaining(['a.ts', 'b.ts']),
        }),
        expect.objectContaining({
          path: 'missing.ts',
          state: 'missing',
          owners: expect.arrayContaining(['a.ts']),
        }),
      ]),
    );
    expect(
      inputs.find((entry) => entry.path === 'missing.ts')?.owners,
    ).not.toContain('b.ts');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
