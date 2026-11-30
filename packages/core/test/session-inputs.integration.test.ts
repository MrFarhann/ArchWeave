import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { AnalysisSession } from '../src/session/index.js';

describe('session input verification', () => {
  it('ignores unrelated dependency, generated, and asset changes while remaining verifiable', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-inputs-'));
    try {
      writeFileSync(path.join(root, 'index.ts'), 'export const value = 1;');
      for (const directory of [
        'node_modules/unused/nested',
        '.next/cache',
        '.nuxt/cache',
        'assets',
      ]) {
        mkdirSync(path.join(root, directory), { recursive: true });
        for (let index = 0; index < 100; index++) {
          writeFileSync(
            path.join(root, directory, `item${index}.bin`),
            'unrelated',
          );
        }
      }
      const session = new AnalysisSession(root);
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
      for (const file of [
        'node_modules/unused/nested/item0.bin',
        '.next/cache/item0.bin',
        '.nuxt/cache/item0.bin',
        'assets/item0.bin',
      ]) {
        writeFileSync(path.join(root, file), 'changed');
        expect((await session.getSnapshot()).freshness).toBe('fresh');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('ignores asset and excluded generated file creation, renaming, and deletion', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-unrelated-'));
    try {
      writeFileSync(path.join(root, 'index.ts'), 'export const value = 1;');
      mkdirSync(path.join(root, 'assets'));
      const session = new AnalysisSession(root);
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');

      const asset = path.join(root, 'assets', 'image.png');
      const renamed = path.join(root, 'assets', 'renamed.png');
      writeFileSync(asset, 'one');
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      writeFileSync(asset, 'two');
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      renameSync(asset, renamed);
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      rmSync(renamed);
      expect((await session.getSnapshot()).freshness).toBe('fresh');

      const generated = path.join(root, '.next');
      mkdirSync(generated);
      writeFileSync(
        path.join(generated, 'generated.ts'),
        'export const x = 1;',
      );
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      renameSync(
        path.join(generated, 'generated.ts'),
        path.join(generated, 'other.ts'),
      );
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      rmSync(generated, { recursive: true });
      expect((await session.getSnapshot()).freshness).toBe('fresh');

      writeFileSync(path.join(root, 'new.ts'), 'export const added = true;');
      const changed = await session.getSnapshot();
      expect(changed.freshness).toBe('freshly-analyzed');
      expect(changed.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refreshes when a consumed declaration or package manifest changes', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-declaration-'));
    try {
      const dependency = path.join(root, 'node_modules', 'example');
      mkdirSync(dependency, { recursive: true });
      writeFileSync(
        path.join(root, 'index.ts'),
        "import { value } from 'example';\nexport const result = value;\n",
      );
      writeFileSync(
        path.join(dependency, 'package.json'),
        '{"name":"example","types":"index.d.ts"}',
      );
      writeFileSync(
        path.join(dependency, 'index.d.ts'),
        'export declare const value: string;',
      );
      const session = new AnalysisSession(root);
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      writeFileSync(
        path.join(dependency, 'index.d.ts'),
        'export declare const value: number;',
      );
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
      writeFileSync(
        path.join(dependency, 'package.json'),
        '{"name":"example","types":"other.d.ts"}',
      );
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('invalidates a previously missing external module when it becomes resolvable', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-missing-'));
    try {
      writeFileSync(
        path.join(root, 'index.ts'),
        "import { value } from 'later';\nexport const result = value;\n",
      );
      const session = new AnalysisSession(root);
      const before = await session.getSnapshot();
      expect(before.report.analysis.edges).toContainEqual(
        expect.objectContaining({
          specifier: 'later',
          resolution: 'unresolved',
        }),
      );
      const dependency = path.join(root, 'node_modules', 'later');
      mkdirSync(dependency, { recursive: true });
      writeFileSync(
        path.join(dependency, 'package.json'),
        '{"name":"later","types":"index.d.ts"}',
      );
      writeFileSync(
        path.join(dependency, 'index.d.ts'),
        'export declare const value: string;',
      );
      const after = await session.getSnapshot();
      expect(after.freshness).toBe('freshly-analyzed');
      expect(after.report.analysis.edges).toContainEqual(
        expect.objectContaining({ specifier: 'later', resolution: 'external' }),
      );
      expect(after.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refreshes on dependency export map changes', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-exports-'));
    try {
      const dependency = path.join(root, 'node_modules', 'example');
      mkdirSync(dependency, { recursive: true });
      writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
      writeFileSync(
        path.join(root, 'tsconfig.json'),
        '{"compilerOptions":{"module":"nodenext","moduleResolution":"nodenext"}}',
      );
      writeFileSync(
        path.join(root, 'index.ts'),
        "import { value } from 'example';\nexport const result = value;\n",
      );
      writeFileSync(
        path.join(dependency, 'package.json'),
        '{"name":"example","exports":{".":{"types":"./index.d.ts"}}}',
      );
      writeFileSync(
        path.join(dependency, 'index.d.ts'),
        'export declare const value: string;',
      );
      const session = new AnalysisSession(root);
      const before = await session.getSnapshot();
      expect(before.report.analysis.edges).toContainEqual(
        expect.objectContaining({
          specifier: 'example',
          resolution: 'external',
        }),
      );
      writeFileSync(
        path.join(dependency, 'package.json'),
        '{"name":"example","exports":{".":null}}',
      );
      const after = await session.getSnapshot();
      expect(after.freshness).toBe('freshly-analyzed');
      expect(after.report.analysis.edges).toContainEqual(
        expect.objectContaining({
          specifier: 'example',
          resolution: 'unresolved',
        }),
      );
      expect(after.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('tracks generated declarations when the compiler actually consumes them', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-generated-'));
    try {
      mkdirSync(path.join(root, '.next', 'types'), { recursive: true });
      writeFileSync(
        path.join(root, 'index.ts'),
        "import { value } from './.next/types/generated';\nexport const result = value;\n",
      );
      const declaration = path.join(root, '.next', 'types', 'generated.d.ts');
      writeFileSync(declaration, 'export declare const value: string;');
      const session = new AnalysisSession(root);
      expect((await session.getSnapshot()).freshness).toBe('freshly-analyzed');
      expect((await session.getSnapshot()).freshness).toBe('fresh');
      writeFileSync(declaration, 'export declare const value: number;');
      const after = await session.getSnapshot();
      expect(after.freshness).toBe('freshly-analyzed');
      expect(after.report).toEqual(await checkWorkspace(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
