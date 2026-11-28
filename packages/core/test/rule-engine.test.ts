import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import { validateProjectConfig } from '../src/config/index.js';
import {
  FrameworkAdapterRegistry,
  type FrameworkAdapter,
} from '../src/frameworks/index.js';
import {
  createDefaultRuleRegistry,
  type ArchitectureRule,
} from '../src/rules/index.js';

const temporaryRoots: string[] = [];
function tempDir(prefix = 'archweave-rules-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

afterEach(() => {
  for (const dir of temporaryRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('architecture rule engine, overrides, and core correctness', () => {
  it('distinguishes runtime vs type-only cycles and supports ignoreTypeOnly option', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'no-circular-dependencies': ['error', { ignoreTypeOnly: true }],
        },
      }),
      'src/a.ts':
        "import type { B } from './b.js'; export interface A { b: B }",
      'src/b.ts':
        "import type { A } from './a.js'; export interface B { a: A }",
    });
    const typeOnlyRes = await checkWorkspace(dir);
    expect(typeOnlyRes.check.summary.passed).toBe(true);
    expect(typeOnlyRes.check.violations).toEqual([]);

    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'no-circular-dependencies': ['error', { ignoreTypeOnly: false }],
        },
      }),
    });
    const strictRes = await checkWorkspace(dir);
    expect(strictRes.check.summary.passed).toBe(false);
    expect(strictRes.check.violations[0]?.ruleId).toBe(
      'no-circular-dependencies',
    );
  });

  it('enforces deep imports, unresolved imports, naming, complexity, and restricted external dependencies', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: {
          modules: {
            domain: 'src/domain/**',
            app: 'src/app/**',
          },
          naming: {
            files: [{ match: 'src/**', style: 'kebab-case' }],
            directories: [{ match: 'src/**', style: 'kebab-case' }],
          },
        },
        rules: {
          'no-deep-imports': [
            'error',
            { maxExternalDepth: 1, maxInternalDepth: 0 },
          ],
          'no-unresolved-imports': 'error',
          'file-naming-convention': 'error',
          'directory-naming-convention': 'error',
          'max-file-dependencies': ['error', { max: 2 }],
          'max-module-dependencies': ['error', { max: 1 }],
          'restricted-external-dependencies': [
            'error',
            {
              disallow: [{ package: 'axios', from: ['domain'] }],
            },
          ],
        },
      }),
      'node_modules/axios/index.d.ts': 'export default function axios(): void;',
      'node_modules/lodash/fp/curry.d.ts':
        'export default function curry(): void;',
      'src/domain/BadName.ts': [
        "import axios from 'axios';",
        "import curry from 'lodash/fp/curry';",
        "import './does-not-exist.js';",
        "import { leaf } from '../app/nested/leaf.js';",
        'export const out = { axios, curry, leaf };',
      ].join('\n'),
      'src/app/nested/leaf.ts': 'export const leaf = 1;',
      'src/BadDir/ok-name.ts': 'export const x = 1;',
    });

    const res = await checkWorkspace(dir);
    const rules = new Set(res.check.violations.map((v) => v.ruleId));
    expect(rules).toContain('no-deep-imports');
    expect(rules).toContain('no-unresolved-imports');
    expect(rules).toContain('file-naming-convention');
    expect(rules).toContain('directory-naming-convention');
    expect(rules).toContain('max-file-dependencies');
    expect(rules).toContain('max-module-dependencies');
    expect(rules).toContain('restricted-external-dependencies');
  });

  it('applies workspace -> package -> path override precedence accurately', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({
        name: 'mono',
        private: true,
        workspaces: ['packages/*'],
      }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'no-unresolved-imports': 'error',
          'max-file-dependencies': ['error', { max: 1 }],
        },
        packages: {
          'packages/relaxed': {
            rules: {
              'max-file-dependencies': ['warn', { max: 5 }],
            },
          },
        },
        overrides: [
          {
            files: ['**/ignored-unresolved.ts'],
            rules: {
              'no-unresolved-imports': 'off',
            },
          },
        ],
      }),
      'packages/strict/package.json': JSON.stringify({ name: '@m/strict' }),
      'packages/strict/src/index.ts':
        "import './a.js'; import './b.js'; export const s = 1;",
      'packages/strict/src/a.ts': 'export const a = 1;',
      'packages/strict/src/b.ts': 'export const b = 1;',
      'packages/strict/src/ignored-unresolved.ts':
        "import './missing.js'; export const ok = 1;",
      'packages/relaxed/package.json': JSON.stringify({ name: '@m/relaxed' }),
      'packages/relaxed/src/index.ts':
        "import './a.js'; import './b.js'; export const r = 1;",
      'packages/relaxed/src/a.ts': 'export const a = 1;',
      'packages/relaxed/src/b.ts': 'export const b = 1;',
    });

    const res = await checkWorkspace(dir);
    expect(
      res.check.violations.some(
        (v) =>
          v.file === 'packages/strict/src/index.ts' && v.severity === 'error',
      ),
    ).toBe(true);
    expect(
      res.check.violations.some(
        (v) => v.file === 'packages/relaxed/src/index.ts',
      ),
    ).toBe(false);
    expect(
      res.check.violations.some(
        (v) => v.file === 'packages/strict/src/ignored-unresolved.ts',
      ),
    ).toBe(false);
  });

  it('supports custom rules and framework adapter rule registration', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({
        name: 'custom-app',
        dependencies: { 'my-framework': '^1.0.0' },
      }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'my-framework/no-banned-marker': 'error',
        },
      }),
      'src/page.ts': "import './banned-helper.js'; export const p = 1;",
      'src/banned-helper.ts': 'export const h = 1;',
    });

    const adapterRule: ArchitectureRule = {
      id: 'my-framework/no-banned-marker',
      description: 'Framework sample rule checking explicit edge targets.',
      category: 'framework',
      defaultSeverity: 'error',
      framework: 'my-framework',
      schema: { type: 'object', additionalProperties: false, properties: {} },
      docs: {
        summary: 'Sample framework adapter rule.',
        rationale: 'Verifies adapter rule registration contract.',
      },
      validateOptions: () => ({}),
      evaluate(context) {
        return context.analysis.edges
          .filter(
            (edge) =>
              context.activeFiles.has(edge.from) &&
              edge.to?.includes('banned-helper'),
          )
          .map((edge) => ({
            file: edge.from,
            line: edge.line,
            column: edge.column,
            target: edge.to ?? undefined,
            message: 'Banned helper imported in framework file.',
            remediation: 'Remove the banned import.',
            evidence: {
              file: edge.from,
              line: edge.line,
              column: edge.column,
              target: edge.to ?? undefined,
            },
          }));
      },
    };

    const customAdapter: FrameworkAdapter = {
      id: 'my-framework',
      detect: () => ({
        adapter: 'my-framework',
        confidence: 'high',
        evidence: [{ kind: 'dependency', value: 'my-framework' }],
      }),
      discoverFiles: (pkg) => pkg.files,
      rules: [adapterRule],
    };

    const adapterRegistry = new FrameworkAdapterRegistry([customAdapter]);
    const ruleRegistry = createDefaultRuleRegistry(adapterRegistry);

    const res = await checkWorkspace(dir, { adapterRegistry, ruleRegistry });
    expect(res.check.violations).toHaveLength(1);
    expect(res.check.violations[0]?.ruleId).toBe(
      'my-framework/no-banned-marker',
    );
  });

  it('handles Stage 2 edge cases: node builtins, require with @types/node, import-equals, import-type nodes, export arrays, and outDir->rootDir workspace exports', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({
        name: 'stage2-mono',
        private: true,
        workspaces: ['packages/*'],
      }),
      'node_modules/@types/node/index.d.ts':
        'declare var require: (id: string) => any;',
      'packages/core/package.json': JSON.stringify({
        name: '@s2/core',
        exports: {
          '.': [{ types: './dist/index.d.ts' }, './dist/index.js'],
        },
      }),
      'packages/core/tsconfig.json': JSON.stringify({
        compilerOptions: { rootDir: 'src', outDir: 'dist' },
      }),
      'packages/core/src/index.ts':
        'export interface CoreType { ok: true }\nexport const coreVal = 1;',
      'packages/app/package.json': JSON.stringify({
        name: '@s2/app',
        dependencies: { '@s2/core': 'workspace:*' },
      }),
      'packages/app/src/main.ts': [
        "import fs from 'node:fs';",
        "import { coreVal } from '@s2/core';",
        "import legacy = require('./cjs.cjs');",
        "export type T = import('./types.js').Shape;",
        'const dyn = require("./cjs.cjs");',
        'export { fs, coreVal, legacy, dyn };',
      ].join('\n'),
      'packages/app/src/cjs.cts': 'export const ok = true;',
      'packages/app/src/types.ts': 'export interface Shape { x: number }',
    });

    const res = await checkWorkspace(dir);
    expect(res.analysis.diagnostics).toEqual([]);
    const edges = res.analysis.edges;
    expect(edges.find((e) => e.specifier === 'node:fs')?.resolution).toBe(
      'external',
    );
    expect(edges.find((e) => e.specifier === '@s2/core')?.to).toBe(
      'packages/core/src/index.ts',
    );
    expect(edges.find((e) => e.specifier === './types.js')?.kind).toBe(
      'type-import',
    );
    expect(
      edges.filter((e) => e.specifier === './cjs.cjs' && e.kind === 'require'),
    ).toHaveLength(2);
  });

  it('rejects invalid configuration schemas and unknown rule options', () => {
    expect(() => validateProjectConfig({ schemaVersion: 2 })).toThrow(
      'schemaVersion',
    );
    expect(() =>
      validateProjectConfig({ schemaVersion: 1, unknownField: true }),
    ).toThrow('Unknown configuration key');
    expect(() =>
      validateProjectConfig({
        schemaVersion: 1,
        rules: { 'non-existent-rule': 'error' },
      }),
    ).toThrow('Unknown rule');
    expect(() =>
      validateProjectConfig({
        schemaVersion: 1,
        rules: { 'max-file-dependencies': ['error', { max: -5 }] },
      }),
    ).toThrow('>= 0');
    expect(() =>
      validateProjectConfig({
        schemaVersion: 1,
        baseline: '../outside/baseline.json',
      }),
    ).toThrow('stay inside');
  });

  it('catches cross-package public API bypasses, package-level cycles, allowOnly external restrictions, and manifest dependencies', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({
        name: 'cross-pkg-mono',
        private: true,
        workspaces: ['packages/*'],
      }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'enforce-public-api': 'error',
          'no-circular-dependencies': ['error', { scope: 'both' }],
          'no-deep-imports': ['error', { maxParentDepth: 1 }],
          'restricted-external-dependencies': [
            'error',
            {
              disallow: [{ package: 'axios' }],
              allowOnly: [
                {
                  from: ['packages/a'],
                  packages: ['zod'],
                },
              ],
              checkManifests: true,
            },
          ],
        },
      }),
      'node_modules/zod/index.d.ts': 'export const z = 1;',
      'node_modules/lodash/index.d.ts': 'export const l = 1;',
      'packages/a/package.json': JSON.stringify({
        name: '@mono/a',
        exports: { '.': './src/index.ts' },
        dependencies: { '@mono/b': 'workspace:*', axios: '^1.0.0' },
      }),
      'packages/a/src/index.ts': [
        "import { secret } from '../../b/src/internal/secret.js';",
        "import { z } from 'zod';",
        "import { l } from 'lodash';",
        'export const out = { secret, z, l };',
      ].join('\n'),
      'packages/b/package.json': JSON.stringify({
        name: '@mono/b',
        exports: { '.': './src/index.ts' },
        dependencies: { '@mono/a': 'workspace:*' },
      }),
      'packages/b/src/index.ts': 'export const pub = 1;',
      'packages/b/src/internal/secret.ts': 'export const secret = 2;',
    });

    const res = await checkWorkspace(dir);
    const rules = new Set(res.check.violations.map((v) => v.ruleId));
    expect(rules).toContain('enforce-public-api');
    expect(rules).toContain('no-circular-dependencies');
    expect(rules).toContain('no-deep-imports');
    expect(rules).toContain('restricted-external-dependencies');
    expect(
      res.check.violations.some(
        (v) =>
          v.ruleId === 'restricted-external-dependencies' &&
          v.file === 'packages/a/package.json',
      ),
    ).toBe(true);
    expect(
      res.check.violations.some(
        (v) =>
          v.ruleId === 'restricted-external-dependencies' &&
          v.target === 'lodash',
      ),
    ).toBe(true);
    expect(
      res.check.violations.some(
        (v) =>
          v.ruleId === 'restricted-external-dependencies' && v.target === 'zod',
      ),
    ).toBe(false);
  });
});
