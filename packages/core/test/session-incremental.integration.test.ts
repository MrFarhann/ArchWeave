import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// Instrument the actual compiler entry point, independently of session metrics.
// TypeScript exposes this as a non-configurable getter, so spyOn cannot wrap it.
const instrumentation = vi.hoisted(() => ({ parsed: [] as string[] }));
vi.mock('typescript', async (importOriginal) => {
  const actual = await importOriginal<typeof import('typescript')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      createSourceFile: (
        ...args: Parameters<typeof actual.default.createSourceFile>
      ) => {
        instrumentation.parsed.push(path.resolve(args[0]));
        return actual.default.createSourceFile(...args);
      },
    },
  };
});

import { checkWorkspace } from '../src/analysis-service.js';
import { AnalysisSession } from '../src/session/index.js';

function source(root: string, name: string, text: string): void {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

describe('incremental session execution', () => {
  it('reuses real compiler parses in a large branching workspace and matches a full analysis', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-incremental-'));
    try {
      source(root, 'package.json', '{"name":"incremental-fixture"}');
      source(root, 'shared.ts', 'export const shared = 1;\n');
      for (let branch = 0; branch < 4; branch++) {
        for (let index = 0; index < 30; index++) {
          const dependency = index === 0 ? '../shared' : `./file${index - 1}`;
          const imported = index === 0 ? 'shared' : `value${index - 1}`;
          source(
            root,
            `branch${branch}/file${index}.ts`,
            `import { ${imported} } from '${dependency}';\nexport const value${index} = ${imported} + ${index};\n`,
          );
        }
      }
      const session = new AnalysisSession(root);
      instrumentation.parsed.length = 0;
      const initial = await session.getSnapshot();
      const initialParses = instrumentation.parsed.filter((file) =>
        file.startsWith(root),
      );
      expect(initial.report.analysis.files).toHaveLength(121);
      expect(initialParses.length).toBeGreaterThanOrEqual(121);
      expect(initial.execution.analysisMode).toBe('full');

      source(
        root,
        'branch0/file29.ts',
        "import { value28 } from './file28';\nexport const value29 = value28 + 42;\n",
      );
      instrumentation.parsed.length = 0;
      const [updated, concurrent] = await Promise.all([
        session.getSnapshot(),
        session.getSnapshot(),
      ]);
      const incrementalParses = instrumentation.parsed.filter((file) =>
        file.startsWith(root),
      );
      expect(updated.freshness).toBe('freshly-analyzed');
      expect(updated.execution.analysisMode).toBe('incremental');
      expect(updated.execution.reusedFiles).toBeGreaterThan(0);
      expect(updated.execution.reparsedFiles).toBeLessThan(
        updated.execution.totalFiles,
      );
      expect(incrementalParses.length).toBeLessThan(initialParses.length);
      expect(incrementalParses).toContain(path.join(root, 'branch0/file29.ts'));
      expect(concurrent.execution.analysisGeneration).toBe(
        updated.execution.analysisGeneration,
      );
      expect(concurrent.report).toEqual(updated.report);
      expect(concurrent.report).not.toBe(updated.report);
      const independent = await checkWorkspace(root);
      expect(updated.report).toEqual(independent);

      const unchanged = await session.getSnapshot();
      expect(unchanged.freshness).toBe('fresh');
      expect(unchanged.execution.analysisMode).toBe('reused');
      expect(unchanged.report).toEqual(independent);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120000);

  it('updates shared dependency consumers and preserves unrelated branches', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-shared-'));
    try {
      source(root, 'shared.ts', 'export const value = 1;\n');
      source(
        root,
        'a.ts',
        "import { value } from './shared'; export const a = value;\n",
      );
      source(
        root,
        'b.ts',
        "import { value } from './shared'; export const b = value;\n",
      );
      source(root, 'unrelated.ts', 'export const other = true;\n');
      const session = new AnalysisSession(root);
      await session.getSnapshot();
      source(root, 'shared.ts', 'export const value = 2;\n');
      const updated = await session.getSnapshot();
      expect(updated.report).toEqual(await checkWorkspace(root));
      expect(updated.execution.invalidatedFiles).toBeGreaterThanOrEqual(3);

      // Reused source nodes must not retain the previous checker's binding when
      // an exported declaration disappears while its importers remain unchanged.
      source(root, 'shared.ts', 'export const renamed = 2;\n');
      const changedExport = await session.getSnapshot();
      expect(changedExport.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'added source',
      (root: string) => source(root, 'added.ts', 'export const added = 1;\n'),
    ],
    [
      'deleted source',
      (root: string) => rmSync(path.join(root, 'dependency.ts')),
    ],
    [
      'renamed source',
      (root: string) =>
        renameSync(
          path.join(root, 'dependency.ts'),
          path.join(root, 'renamed.ts'),
        ),
    ],
    [
      'missing import resolved',
      (root: string) =>
        source(root, 'missing.ts', 'export const missing = 1;\n'),
    ],
    [
      'TypeScript configuration',
      (root: string) =>
        source(root, 'tsconfig.json', '{"compilerOptions":{"strict":true}}'),
    ],
    [
      'global declaration',
      (root: string) =>
        source(
          root,
          'globals.d.ts',
          'declare global { interface Window { changed: string } } export {};\n',
        ),
    ],
    [
      'module augmentation',
      (root: string) =>
        source(
          root,
          'dependency.ts',
          "export const dependency = 1;\ndeclare module './index' { interface Added { value: string } }\n",
        ),
    ],
  ])('falls back safely for %s', async (_name, change) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-fallback-'));
    try {
      source(
        root,
        'index.ts',
        "import './dependency'; import './missing'; export const entry = 1;\n",
      );
      source(root, 'dependency.ts', 'export const dependency = 1;\n');
      source(
        root,
        'globals.d.ts',
        'declare global { interface Window { before: string } } export {};\n',
      );
      const session = new AnalysisSession(root);
      await session.getSnapshot();
      change(root);
      const updated = await session.getSnapshot();
      expect(updated.execution.analysisMode).toBe('full');
      expect(updated.execution.fallbackReasons.length).toBeGreaterThan(0);
      expect(updated.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
