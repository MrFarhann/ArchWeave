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
  it('enables explicitly selected package presets and package-only boundary rules', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        packages: {
          'packages/feature': { architecture: { preset: 'feature-based' } },
          'packages/boundary': {
            architecture: {
              modules: { a: 'src/a/**', b: 'src/b/**' },
              boundaries: [{ from: 'a', disallow: ['b'] }],
            },
          },
        },
      }),
      'packages/feature/package.json': JSON.stringify({ name: 'feature' }),
      'packages/feature/src/features/a/index.ts':
        "import { b } from '../b/index.js'; export const a = b;",
      'packages/feature/src/features/b/index.ts': 'export const b = 1;',
      'packages/boundary/package.json': JSON.stringify({ name: 'boundary' }),
      'packages/boundary/src/a/index.ts':
        "import { b } from '../b/index.js'; export const a = b;",
      'packages/boundary/src/b/index.ts': 'export const b = 1;',
    });
    const result = await checkWorkspace(dir);
    expect(result.check.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'no-cross-feature-imports',
          file: 'packages/feature/src/features/a/index.ts',
        }),
        expect.objectContaining({
          ruleId: 'no-forbidden-imports',
          file: 'packages/boundary/src/a/index.ts',
        }),
      ]),
    );
  });

  it('applies package severity to directory violations when no workspace rule exists', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        packages: {
          'packages/example': {
            rules: {
              'directory-naming-convention': [
                'warn',
                { defaultStyle: 'kebab-case' },
              ],
            },
          },
        },
      }),
      'packages/example/package.json': JSON.stringify({ name: 'example' }),
      'packages/example/src/BadDir/file.ts': 'export const value = 1;',
    });
    const result = await checkWorkspace(dir);
    expect(result.check.violations).toContainEqual(
      expect.objectContaining({
        ruleId: 'directory-naming-convention',
        file: 'packages/example/src/BadDir',
        severity: 'warn',
      }),
    );
  });

  it('reports a cycle when the first file is disabled but another cycle member is active', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-circular-dependencies': 'error' },
        overrides: [
          { files: 'src/a.ts', rules: { 'no-circular-dependencies': 'off' } },
        ],
      }),
      'src/a.ts': "import './b.js'; export const a = 1;",
      'src/b.ts': "import './a.js'; export const b = 1;",
    });
    const result = await checkWorkspace(dir);
    expect(result.check.violations).toContainEqual(
      expect.objectContaining({
        ruleId: 'no-circular-dependencies',
        file: 'src/b.ts',
        severity: 'error',
      }),
    );
  });

  it('reports a package cycle when only a non-first package enables the rule', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        packages: {
          'packages/b': {
            rules: {
              'no-circular-dependencies': ['error', { scope: 'package' }],
            },
          },
        },
      }),
      'packages/a/package.json': JSON.stringify({
        name: 'a',
        dependencies: { b: 'workspace:*' },
      }),
      'packages/b/package.json': JSON.stringify({
        name: 'b',
        dependencies: { a: 'workspace:*' },
      }),
    });
    const result = await checkWorkspace(dir);
    expect(result.check.violations).toContainEqual(
      expect.objectContaining({
        ruleId: 'no-circular-dependencies',
        file: 'packages/b/package.json',
        severity: 'error',
      }),
    );
  });

  it('does not fabricate a package cycle path from sorted component members', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'package.json': JSON.stringify({ workspaces: ['packages/*'] }),
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-circular-dependencies': ['error', { scope: 'package' }] },
      }),
      'packages/a/package.json': JSON.stringify({
        name: 'a',
        dependencies: { c: 'workspace:*' },
      }),
      'packages/b/package.json': JSON.stringify({
        name: 'b',
        dependencies: { a: 'workspace:*' },
      }),
      'packages/c/package.json': JSON.stringify({
        name: 'c',
        dependencies: { b: 'workspace:*' },
      }),
    });
    const result = await checkWorkspace(dir);
    const cycle = result.check.violations.find(
      (v) => v.ruleId === 'no-circular-dependencies',
    );
    expect(cycle).toBeDefined();
    expect(cycle?.evidence.paths).toBeUndefined();
    expect(cycle?.evidence.details?.packages).toEqual([
      'packages/a',
      'packages/b',
      'packages/c',
    ]);
  });

  it('does not duplicate the same cycle when members have different options', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: {
          'no-circular-dependencies': ['error', { ignoreTypeOnly: true }],
        },
        overrides: [
          {
            files: 'src/b.ts',
            rules: {
              'no-circular-dependencies': ['error', { ignoreTypeOnly: false }],
            },
          },
        ],
      }),
      'src/a.ts': "import './b.js'; export const a = 1;",
      'src/b.ts': "import './a.js'; export const b = 1;",
    });
    const result = await checkWorkspace(dir);
    expect(
      result.check.violations.filter(
        (v) => v.ruleId === 'no-circular-dependencies',
      ),
    ).toHaveLength(1);
  });

  it('counts module-wide dependencies despite per-file rule options', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        architecture: {
          modules: { a: 'src/a/**', b: 'src/b/**', c: 'src/c/**' },
        },
        rules: { 'max-module-dependencies': ['error', { max: 1 }] },
        overrides: [
          {
            files: 'src/a/second.ts',
            rules: { 'max-module-dependencies': ['error', { max: 10 }] },
          },
        ],
      }),
      'src/a/first.ts': "import '../b/index.js'; export const a = 1;",
      'src/a/second.ts': "import '../c/index.js'; export const a = 2;",
      'src/b/index.ts': 'export const b = 1;',
      'src/c/index.ts': 'export const c = 1;',
    });
    const result = await checkWorkspace(dir);
    expect(result.check.violations).toContainEqual(
      expect.objectContaining({
        ruleId: 'max-module-dependencies',
        file: 'src/a/first.ts',
      }),
    );
  });

  it('keeps dependency violation fingerprints stable when unrelated lines move', async () => {
    const dir = tempDir();
    writeFiles(dir, {
      'archweave.config.json': JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
      'src/index.ts': "import './missing.js'; export const value = 1;",
    });
    const before = await checkWorkspace(dir);
    writeFiles(dir, {
      'src/index.ts': "\n\nimport './missing.js'; export const value = 1;",
    });
    const after = await checkWorkspace(dir);
    expect(before.check.violations).toHaveLength(1);
    expect(after.check.violations.map((v) => v.fingerprint)).toEqual(
      before.check.violations.map((v) => v.fingerprint),
    );
  });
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
