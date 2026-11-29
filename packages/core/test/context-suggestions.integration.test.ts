import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import {
  findSimilarModules,
  suggestFileLocations,
} from '../src/context/suggestions.js';
import type { ContextBundle } from '../src/contracts/index.js';

const roots: string[] = [];
function fixture(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-suggestions-'));
  roots.push(root);
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ workspaces: ['apps/*'] }),
    'archweave.config.json': JSON.stringify({
      schemaVersion: 1,
      packages: { 'apps/*': { architecture: { preset: 'feature-based' } } },
    }),
    'apps/store/package.json': JSON.stringify({ name: 'store' }),
    'apps/store/src/features/payments/services/payment-service.ts':
      "import { order } from '../../orders/services/order-service.js'; export const payment = order;",
    'apps/store/src/features/payments/controllers/payment-controller.ts':
      'export const controller = 1;',
    'apps/store/src/features/orders/services/order-service.ts':
      'export const order = 1;',
    'apps/admin/package.json': JSON.stringify({ name: 'admin' }),
    'apps/admin/src/features/reports/index.ts': 'export const report = 1;',
  };
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(root, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('location and module suggestions', () => {
  it('accepts the original context bundle shape', () => {
    const legacy: ContextBundle = {
      schemaVersion: 1,
      root: '.',
      files: [],
      boundaryConstraints: [],
      truncated: false,
    };
    expect(legacy.files).toEqual([]);
  });

  it('ranks existing directories within the requested package and configured module', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const request = {
      root,
      packagePath: 'apps/store',
      module: 'payments',
      entityType: 'service',
      proposedName: 'refund-service',
      maxResults: 1,
    };
    const result = suggestFileLocations(report, request);
    expect(result).toEqual(suggestFileLocations(report, request));
    expect(result.truncated).toBe(true);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({
      file: 'apps/store/src/features/payments/services/refund-service.ts',
      exists: false,
    });
    expect(result.suggestions[0].evidence).toContainEqual(
      expect.objectContaining({ kind: 'configured-architecture' }),
    );
    expect(result.suggestions[0].evidence).toContainEqual(
      expect.objectContaining({
        kind: 'heuristic',
        detail: expect.stringContaining('.ts'),
      }),
    );
    expect(
      result.suggestions[0].examples.every((file) =>
        report.analysis.files.includes(file),
      ),
    ).toBe(true);
  });

  it('rejects unsafe names, unknown scopes, and overlarge bounds without writing', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const request = {
      root,
      packagePath: 'store',
      module: 'payments',
      entityType: 'service',
      proposedName: '../escape.ts',
    };
    expect(() => suggestFileLocations(report, request)).toThrow(
      'safe filename',
    );
    expect(() =>
      suggestFileLocations(report, { ...request, proposedName: 'CON.ts' }),
    ).toThrow('safe filename');
    expect(() =>
      suggestFileLocations(report, {
        ...request,
        proposedName: 'example.ts',
        maxResults: 21,
      }),
    ).toThrow('maxResults');
    expect(() =>
      suggestFileLocations(report, {
        ...request,
        proposedName: 'example.ts',
        packagePath: '../outside',
      }),
    ).toThrow('packagePath');
    expect(
      suggestFileLocations(report, {
        ...request,
        proposedName: 'example.ts',
        module: 'unknown',
      }).suggestions,
    ).toEqual([]);
  });

  it('reports existing ignored files instead of presenting them as available', async () => {
    const root = fixture();
    const existing = path.join(
      root,
      'apps/store/src/features/payments/services/reserved.ts',
    );
    writeFileSync(path.join(root, '.gitignore'), '**/reserved.ts\n');
    writeFileSync(existing, 'ignored');
    const report = await checkWorkspace(root);
    expect(report.analysis.files).not.toContain(
      'apps/store/src/features/payments/services/reserved.ts',
    );
    const result = suggestFileLocations(report, {
      root,
      packagePath: 'store',
      module: 'payments',
      entityType: 'service',
      proposedName: 'reserved.ts',
    });
    expect(
      result.suggestions.find((item) =>
        item.file.endsWith('/services/reserved.ts'),
      )?.exists,
    ).toBe(true);
  });

  it('explains similarity using configured roles and confirmed static relationships', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    const request = {
      root,
      sourceFile:
        'apps/store/src/features/payments/services/payment-service.ts',
    };
    const result = findSimilarModules(report, request);
    expect(result).toEqual(findSimilarModules(report, request));
    expect(result.resolution).toMatchObject({
      method: 'source-file',
      inputKind: 'sourceFile',
      selectedFile: request.sourceFile,
      ambiguous: false,
    });
    expect(result.modules).toContainEqual(
      expect.objectContaining({
        key: 'apps/store::orders',
        evidence: expect.arrayContaining([
          expect.objectContaining({ kind: 'static-dependency' }),
        ]),
      }),
    );
    expect(
      result.modules
        .flatMap((item) => item.examples)
        .every((file) => report.analysis.files.includes(file)),
    ).toBe(true);
    expect(() =>
      findSimilarModules(report, { root, sourceFile: '../outside.ts' }),
    ).toThrow('workspace-relative');
  });

  it('resolves query, module, symbol, and task inputs using existing ranked source files', async () => {
    const root = fixture();
    const report = await checkWorkspace(root);
    for (const [field, value] of [
      ['query', 'payment'],
      ['module', 'payments'],
      ['symbol', 'payment'],
      ['task', 'payment'],
    ] as const) {
      const request = { root, [field]: value };
      const result = findSimilarModules(report, request);
      expect(result).toEqual(findSimilarModules(report, request));
      expect(result.resolution).toMatchObject({
        method: 'ranked-query',
        inputKind: field,
        input: value,
      });
      expect(report.analysis.files).toContain(result.resolution.selectedFile);
      expect(result.resolution.reasons.length).toBeGreaterThan(0);
      expect(
        result.modules
          .flatMap((item) => item.examples)
          .every((file) => report.analysis.files.includes(file)),
      ).toBe(true);
    }
    expect(() =>
      findSimilarModules(report, { root, query: 'thisworddoesnotexist739124' }),
    ).toThrow('No discovered source file matched');
    expect(() => findSimilarModules(report, { root })).toThrow('exactly one');
    expect(() =>
      findSimilarModules(report, {
        root,
        query: 'payment',
        module: 'payments',
      }),
    ).toThrow('exactly one');
    expect(() => findSimilarModules(report, { root, query: '  ' })).toThrow(
      'non-empty',
    );
  });

  it('reports equal-ranked source candidates without hiding ambiguity', async () => {
    const root = fixture();
    const directory = path.join(root, 'apps/store/src/features/payments');
    writeFileSync(
      path.join(directory, 'copy-one.ts'),
      'export const uniqueProbe = 1;',
    );
    writeFileSync(
      path.join(directory, 'copy-two.ts'),
      'export const uniqueProbe = 2;',
    );
    const report = await checkWorkspace(root);
    const result = findSimilarModules(report, { root, symbol: 'uniqueProbe' });
    expect(result.resolution.ambiguous).toBe(true);
    expect(result.resolution.tiedCandidates).toEqual([
      'apps/store/src/features/payments/copy-one.ts',
      'apps/store/src/features/payments/copy-two.ts',
    ]);
    expect(result.resolution.selectedFile).toBe(
      result.resolution.tiedCandidates[0],
    );
  });
});
