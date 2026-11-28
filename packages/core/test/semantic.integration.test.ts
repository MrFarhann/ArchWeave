import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeProject } from '../src/analyzer.js';
import { analyzeWorkspace } from '../src/analysis-service.js';

describe('semantic project analysis', () => {
  it('resolves workspace symbol references only for explicit workspace links', async () => {
    const result = await analyzeWorkspace(resolve('fixtures/monorepo'));
    const refs = result.references.filter(
      (reference) => reference.file === 'apps/storefront/src/page.ts',
    );
    expect(refs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: expect.objectContaining({
            file: 'packages/shared/src/index.ts',
            name: 'label',
          }),
        }),
        expect.objectContaining({
          kind: 'call',
          target: expect.objectContaining({
            file: 'packages/shared/src/format.ts',
            name: 'format',
          }),
        }),
      ]),
    );
    expect(
      refs.some(
        (reference) => reference.target.file === 'packages/ui/src/index.ts',
      ),
    ).toBe(false);
  });

  it('preserves a compiler-resolved source alias ahead of workspace mapping', async () => {
    const root = mkdtempSync(join(os.tmpdir(), 'archweave-alias-'));
    try {
      mkdirSync(join(root, 'apps', 'app'), { recursive: true });
      mkdirSync(join(root, 'packages', 'shared'), { recursive: true });
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ workspaces: ['apps/*', 'packages/*'] }),
      );
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            baseUrl: '.',
            paths: { '@example/shared': ['./local.ts'] },
          },
        }),
      );
      writeFileSync(join(root, 'local.ts'), 'export const chosen = 1;');
      writeFileSync(
        join(root, 'apps', 'app', 'package.json'),
        JSON.stringify({
          name: 'app',
          dependencies: { '@example/shared': 'workspace:*' },
        }),
      );
      writeFileSync(
        join(root, 'apps', 'app', 'index.ts'),
        "import { chosen } from '@example/shared';\nexport const result = chosen;\n",
      );
      writeFileSync(
        join(root, 'packages', 'shared', 'package.json'),
        JSON.stringify({ name: '@example/shared', main: './index.ts' }),
      );
      writeFileSync(
        join(root, 'packages', 'shared', 'index.ts'),
        'export const chosen = 2;',
      );
      const result = await analyzeWorkspace(root);
      expect(
        result.edges.find((edge) => edge.from === 'apps/app/index.ts')?.to,
      ).toBe('local.ts');
      expect(result.references).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: 'apps/app/index.ts',
            target: expect.objectContaining({
              file: 'local.ts',
              name: 'chosen',
            }),
          }),
        ]),
      );
      expect(
        result.references.some(
          (reference) =>
            reference.file === 'apps/app/index.ts' &&
            reference.target.file === 'packages/shared/index.ts',
        ),
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports oversized source inputs without reading or indexing them', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'archweave-limit-'));
    try {
      writeFileSync(join(root, 'large.ts'), 'x'.repeat(2 * 1024 * 1024 + 1));
      writeFileSync(
        join(root, 'index.ts'),
        "import './large';\nexport default interface PublicType { id: string }\n",
      );
      const result = analyzeProject(root);
      expect(result.files).not.toContain('large.ts');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: 'large.ts',
            category: 'incomplete',
            message: expect.stringContaining('byte limit'),
          }),
        ]),
      );
      expect(
        result.edges.find((edge) => edge.specifier === './large')?.resolution,
      ).toBe('unresolved');
      expect(result.exports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'default',
            localName: 'PublicType',
            typeOnly: true,
          }),
        ]),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('distinguishes all-type inline re-exports from mixed runtime exports', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'archweave-exports-'));
    try {
      writeFileSync(
        join(root, 'domain.ts'),
        'export interface X {}\nexport const value = 1;\n',
      );
      writeFileSync(
        join(root, 'types.ts'),
        "export { type X } from './domain';\n",
      );
      writeFileSync(
        join(root, 'mixed.ts'),
        "export { type X, value } from './domain';\n",
      );
      const result = analyzeProject(root);
      expect(result.edges.find((edge) => edge.from === 'types.ts')?.kind).toBe(
        'type-re-export',
      );
      expect(result.edges.find((edge) => edge.from === 'mixed.ts')?.kind).toBe(
        're-export',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves aliases, calls, inheritance and exports to concrete declarations', () => {
    const root = mkdtempSync(join(os.tmpdir(), 'archweave-semantic-'));
    try {
      writeFileSync(
        join(root, 'domain.ts'),
        'export class Base {}\nexport interface Contract {}\nexport function run() {}\n',
      );
      writeFileSync(
        join(root, 'main.ts'),
        "import { Base as Parent, Contract, run as execute } from './domain';\nexport class Child extends Parent implements Contract { method() { execute(); } }\nexport { run as renamed } from './domain';\nexport * from './domain';\nexport default Child;\n",
      );
      const result = analyzeProject(root);
      const base = result.symbols.find((symbol) => symbol.name === 'Base');
      const child = result.symbols.find((symbol) => symbol.name === 'Child');
      const run = result.symbols.find((symbol) => symbol.name === 'run');
      expect(base?.id).toBe(
        JSON.stringify(['domain.ts', 'class', 'Base', 1, 14]),
      );
      expect(result.references).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'extends',
            sourceId: child?.id,
            target: expect.objectContaining({ id: base?.id }),
          }),
          expect.objectContaining({
            kind: 'implements',
            sourceId: child?.id,
            target: expect.objectContaining({ name: 'Contract' }),
          }),
          expect.objectContaining({
            kind: 'call',
            target: expect.objectContaining({ id: run?.id }),
          }),
        ]),
      );
      expect(result.exports).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            file: 'domain.ts',
            name: 'Base',
            kind: 'named',
          }),
          expect.objectContaining({
            file: 'main.ts',
            name: 'renamed',
            localName: 'run',
            kind: 're-export',
            specifier: './domain',
          }),
          expect.objectContaining({
            file: 'main.ts',
            name: '*',
            kind: 'export-all',
          }),
          expect.objectContaining({
            file: 'main.ts',
            name: 'default',
            localName: 'Child',
            kind: 'default',
          }),
        ]),
      );
      expect(analyzeProject(root)).toEqual(result);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not follow external config extends or symlinked sources', () => {
    const parent = mkdtempSync(join(os.tmpdir(), 'archweave-containment-'));
    const root = join(parent, 'project');
    const outside = join(parent, 'outside');
    try {
      mkdirSync(root);
      mkdirSync(outside);
      mkdirSync(join(root, '.env-secrets'));
      writeFileSync(
        join(outside, 'private.ts'),
        'export const confidentialOutsideSymbol = 1;',
      );
      writeFileSync(
        join(root, '.env-secrets', 'hidden.ts'),
        'export const confidentialInsideSymbol = 1;',
      );
      writeFileSync(
        join(parent, 'secret-config.json'),
        JSON.stringify({
          compilerOptions: {
            baseUrl: '.',
            paths: { external: ['outside/private.ts'] },
          },
        }),
      );
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({ extends: '../secret-config.json' }),
      );
      writeFileSync(
        join(root, 'index.ts'),
        "import { confidentialOutsideSymbol } from './link/private';\nimport { confidentialOutsideSymbol as alias } from 'external';\nimport { confidentialInsideSymbol } from './visible/hidden';\nexport const value = confidentialOutsideSymbol + alias + confidentialInsideSymbol;\n",
      );
      symlinkSync(outside, join(root, 'link'), 'junction');
      symlinkSync(
        join(root, '.env-secrets'),
        join(root, 'visible'),
        'junction',
      );
      const result = analyzeProject(root);
      expect(
        result.edges
          .filter((edge) => edge.resolution === 'unresolved')
          .map((edge) => edge.specifier),
      ).toEqual(['./link/private', 'external', './visible/hidden']);
      expect(
        result.symbols.some(
          (symbol) => symbol.name === 'confidentialOutsideSymbol',
        ),
      ).toBe(false);
      expect(
        result.references.some(
          (reference) => reference.target.name === 'confidentialOutsideSymbol',
        ),
      ).toBe(false);
      expect(
        result.symbols.some(
          (symbol) => symbol.name === 'confidentialInsideSymbol',
        ),
      ).toBe(false);
      expect(
        result.references.some(
          (reference) => reference.target.name === 'confidentialInsideSymbol',
        ),
      ).toBe(false);
      expect(
        result.diagnostics.some((diagnostic) =>
          diagnostic.message.includes('secret-config.json'),
        ),
      ).toBe(true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
