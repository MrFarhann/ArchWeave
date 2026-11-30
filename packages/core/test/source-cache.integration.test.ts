import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { analyzeProject } from '../src/analyzer.js';
import {
  CompilerSourceCache,
  isSafeModuleText,
} from '../src/parser/source-cache.js';

describe('compiler syntax reuse', () => {
  it('fails closed for scripts, augmentation, directives and malformed source', () => {
    expect(isSafeModuleText('module.ts', 'export const value = 1;')).toBe(true);
    expect(isSafeModuleText('script.ts', 'const value = 1;')).toBe(false);
    expect(
      isSafeModuleText(
        'template.ts',
        'const text = `\nexport const x = 1;\n`;',
      ),
    ).toBe(false);
    expect(
      isSafeModuleText(
        'global.ts',
        'export {}; declare /* separator */ global { interface Window { x: number } }',
      ),
    ).toBe(false);
    expect(
      isSafeModuleText(
        'augment.ts',
        "export {}; declare /* separator */ module './other' { interface X {} }",
      ),
    ).toBe(false);
    expect(isSafeModuleText('namespace.ts', 'export namespace N {}')).toBe(
      false,
    );
    expect(
      isSafeModuleText(
        'refs.ts',
        '/// <reference path="./other.ts" />\nexport {};',
      ),
    ).toBe(false);
    expect(isSafeModuleText('broken.ts', 'export const value = ;')).toBe(false);
    expect(isSafeModuleText('types.d.ts', 'export interface Value {}')).toBe(
      false,
    );
  });

  it('reuses unchanged source objects and recomputes references after a dependency changes', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-source-cache-'));
    try {
      const dependency = path.join(root, 'dependency.ts');
      const consumer = path.join(root, 'consumer.ts');
      writeFileSync(dependency, 'export const first = 1;\n');
      writeFileSync(
        consumer,
        "import * as dep from './dependency'; export const value = dep.first;\n",
      );

      const initialParse = vi.fn(ts.createSourceFile);
      const initial = new CompilerSourceCache(undefined, initialParse);
      const initialCalls = vi.spyOn(initial, 'sourceFile');
      analyzeProject(root, undefined, undefined, undefined, initial);
      const consumerIndex = initialCalls.mock.calls.findIndex(
        (call) => path.normalize(call[1]) === consumer,
      );
      const dependencyIndex = initialCalls.mock.calls.findIndex(
        (call) => path.normalize(call[1]) === dependency,
      );
      expect(consumerIndex).toBeGreaterThanOrEqual(0);
      expect(dependencyIndex).toBeGreaterThanOrEqual(0);
      expect(initialParse).toHaveBeenCalledTimes(2);
      const previousConsumer = initialCalls.mock.results[consumerIndex]?.value;
      const previousDependency =
        initialCalls.mock.results[dependencyIndex]?.value;

      writeFileSync(dependency, 'export const renamed = 2;\n');
      const nextParse = vi.fn(ts.createSourceFile);
      const next = new CompilerSourceCache(initial, nextParse);
      const nextCalls = vi.spyOn(next, 'sourceFile');
      const incremental = analyzeProject(
        root,
        undefined,
        undefined,
        undefined,
        next,
      );
      const nextConsumer = nextCalls.mock.calls.findIndex(
        (call) => path.normalize(call[1]) === consumer,
      );
      const nextDependency = nextCalls.mock.calls.findIndex(
        (call) => path.normalize(call[1]) === dependency,
      );
      expect(nextCalls.mock.results[nextConsumer]?.value).toBe(
        previousConsumer,
      );
      expect(nextCalls.mock.results[nextDependency]?.value).not.toBe(
        previousDependency,
      );
      expect(next.reusedFiles).toBe(1);
      expect(next.reparsedFiles).toBe(1);
      expect(next.reanalyzedFiles).toBe(2);
      expect(nextParse).toHaveBeenCalledTimes(1);
      expect(path.normalize(nextParse.mock.calls[0]?.[0] ?? '')).toBe(
        dependency,
      );
      expect(incremental).toEqual(analyzeProject(root));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
