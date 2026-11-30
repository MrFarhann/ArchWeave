import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { AnalysisSession } from '../src/session/index.js';

function write(root: string, file: string, text: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

describe('incremental semantic generations', () => {
  it('matches an independent analysis through repeated changes to exported types and barrels', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-generations-'));
    try {
      write(root, 'package.json', '{"name":"generations"}');
      write(root, 'api.ts', 'export const value = { name: "before" };\n');
      write(root, 'barrel.ts', "export { value } from './api';\n");
      write(
        root,
        'index.ts',
        "import { value } from './barrel'; export const result = value;\n",
      );
      const session = new AnalysisSession(root);
      await session.getSnapshot();

      const edits = [
        // The importer and barrel remain unchanged across these generations.
        ['api.ts', 'export const value = { name: 123, extra: true };\n'],
        ['api.ts', 'export const renamed = 1;\n'],
        [
          'api.ts',
          'export function value(input: string): string;\nexport function value(input: number): number;\nexport function value(input: string | number) { return input; }\n',
        ],
        [
          'api.ts',
          'export function value(input: boolean): boolean;\nexport function value(input: boolean) { return input; }\n',
        ],
        [
          'api.ts',
          'export function value<T extends { id: string }>(input: T): T { return input; }\n',
        ],
        [
          'api.ts',
          'export function value<T extends { id: number }>(input: T): T { return input; }\n',
        ],
        [
          'api.ts',
          'export interface Item { a: string }\nexport interface Item { b: number }\nexport const value: Item = { a: "a", b: 1 };\n',
        ],
        [
          'api.ts',
          'export interface Item { a: number }\nexport interface Item { c: boolean }\nexport const value: Item = { a: 1, c: true };\n',
        ],
        ['barrel.ts', "export { renamed as value } from './api';\n"],
      ] as const;
      for (const [file, text] of edits) {
        write(root, file, text);
        const updated = await session.getSnapshot();
        expect(updated.freshness, file).toBe('freshly-analyzed');
        expect(updated.execution.analysisMode, file).toBe('incremental');
        expect(updated.report, file).toEqual(await checkWorkspace(root));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('matches a full analysis across compiler groups and falls back for resolution and augmentation changes', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-groups-'));
    try {
      write(
        root,
        'package.json',
        '{"name":"monorepo","workspaces":["packages/*"]}',
      );
      write(root, 'packages/a/package.json', '{"name":"a"}');
      write(root, 'packages/b/package.json', '{"name":"b"}');
      write(
        root,
        'packages/a/tsconfig.json',
        '{"compilerOptions":{"strict":true}}',
      );
      write(
        root,
        'packages/b/tsconfig.json',
        '{"compilerOptions":{"baseUrl":".","paths":{"@a/*":["../a/*"]}}}',
      );
      write(
        root,
        'packages/a/api.ts',
        'export interface Value { name: string }\nexport const value: Value = { name: "a" };\n',
      );
      write(
        root,
        'packages/b/index.ts',
        "import { value } from '@a/api'; export const result = value;\n",
      );
      // Keep these inputs unchanged during the first two edits: their cached
      // syntax must not carry stale bindings into a later compiler group.
      write(
        root,
        'packages/b/augment.ts',
        "import '../a/api'; declare module '../a/api' { interface Value { extra?: string } }\n",
      );
      write(
        root,
        'packages/b/external.d.ts',
        'declare global { interface Window { fixture: string } } export {};\n',
      );
      write(root, 'packages/b/other.ts', 'export const other = 1;\n');
      const session = new AnalysisSession(root);
      await session.getSnapshot();

      for (const [file, text, mode] of [
        [
          'packages/a/api.ts',
          'export interface Value { name: number }\nexport const value: Value = { name: 1 };\n',
          'incremental',
        ],
        ['packages/b/other.ts', 'export const other = 2;\n', 'incremental'],
        [
          'packages/b/tsconfig.json',
          '{"compilerOptions":{"baseUrl":".","paths":{"@a/*":["./*"]}}}',
          'full',
        ],
        [
          'packages/a/api.ts',
          "export interface Value { name: number }\ndeclare module './api' { interface Value { extra: string } }\n",
          'full',
        ],
        [
          'packages/b/external.d.ts',
          'declare global { interface Window { fixture: number } } export {};\n',
          'full',
        ],
      ] as const) {
        write(root, file, text);
        const updated = await session.getSnapshot();
        expect(updated.freshness, file).toBe('freshly-analyzed');
        expect(updated.execution.analysisMode, file).toBe(mode);
        if (mode === 'full')
          expect(updated.execution.fallbackReasons.length).toBeGreaterThan(0);
        expect(updated.report, file).toEqual(await checkWorkspace(root));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
