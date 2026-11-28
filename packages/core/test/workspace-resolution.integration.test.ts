import path from 'node:path';
import os from 'node:os';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { analyzeProject } from '../src/analyzer.js';
import { analyzeWorkspace } from '../src/analysis-service.js';
import {
  discoverWorkspace,
  resolveWorkspaceImport,
} from '../src/workspace/index.js';

const root = path.resolve('fixtures/monorepo');

describe('workspace package import resolution', () => {
  it('resolves explicit workspace imports, subpaths, and conditions using discovered files', async () => {
    const workspace = await discoverWorkspace(root);
    const files = analyzeProject(root).files;
    const from = 'apps/storefront/src/page.ts';
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/shared', files),
    ).toEqual({
      status: 'resolved',
      file: 'packages/shared/src/index.ts',
      packagePath: 'packages/shared',
      evidence: 'explicit-workspace',
    });
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/shared/format', files),
    ).toMatchObject({
      status: 'resolved',
      file: 'packages/shared/src/format.ts',
    });
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/shared', files, [
        'require',
        'node',
      ]),
    ).toMatchObject({
      status: 'resolved',
      file: 'packages/shared/src/legacy.cts',
    });
    expect(
      resolveWorkspaceImport(
        workspace,
        'apps/api/src/index.ts',
        '@fixture/shared',
        files,
      ),
    ).toMatchObject({
      status: 'resolved',
      file: 'packages/shared/src/index.ts',
    });
  });

  it('keeps blocked, missing, and name-only targets unresolved', async () => {
    const workspace = await discoverWorkspace(root);
    const files = analyzeProject(root).files;
    const from = 'apps/storefront/src/page.ts';
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/shared/private', files),
    ).toEqual({
      status: 'unresolved',
      reason: 'Package export is explicitly blocked',
    });
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/shared/missing', files),
    ).toMatchObject({ status: 'unresolved' });
    expect(
      resolveWorkspaceImport(workspace, from, '@fixture/ui', files),
    ).toEqual({
      status: 'unresolved',
      reason: 'No explicit workspace dependency declaration',
    });
    expect(resolveWorkspaceImport(workspace, from, 'next', files)).toEqual({
      status: 'not-workspace',
    });
    expect(
      resolveWorkspaceImport(
        workspace,
        '../outside.ts',
        '@fixture/shared',
        files,
      ),
    ).toMatchObject({ status: 'unresolved' });
  });

  it('integrates proven workspace targets and removes only their unresolved diagnostics', async () => {
    const result = await analyzeWorkspace(root);
    expect(result.edges).toContainEqual(
      expect.objectContaining({
        from: 'apps/storefront/src/page.ts',
        specifier: '@fixture/shared/format',
        to: 'packages/shared/src/format.ts',
        resolution: 'resolved',
        workspaceEvidence: 'explicit-workspace',
      }),
    );
    expect(
      result.diagnostics.some(
        (diagnostic) =>
          diagnostic.message === 'Unresolved module: @fixture/shared',
      ),
    ).toBe(false);
    expect(
      result.diagnostics.some((diagnostic) =>
        diagnostic.message.includes(
          'Unresolved workspace import: @fixture/ui (No explicit workspace dependency declaration)',
        ),
      ),
    ).toBe(true);
  });

  it('maps a dependency classified external back to a workspace source when explicit evidence exists', async () => {
    const temporary = await mkdtemp(
      path.join(os.tmpdir(), 'archweave-resolution-'),
    );
    try {
      await cp(root, temporary, { recursive: true });
      const external = path.join(
        temporary,
        'node_modules',
        '@fixture',
        'shared',
      );
      await mkdir(external, { recursive: true });
      await writeFile(
        path.join(external, 'package.json'),
        JSON.stringify({ name: '@fixture/shared', types: 'index.d.ts' }),
      );
      await writeFile(
        path.join(external, 'index.d.ts'),
        'export declare const label: string;',
      );
      const edge = (item: { from: string; specifier: string }) =>
        item.from === 'apps/api/src/index.ts' &&
        item.specifier === '@fixture/shared';
      expect(analyzeProject(temporary).edges.find(edge)?.resolution).toBe(
        'external',
      );
      expect(
        (await analyzeWorkspace(temporary)).edges.find(edge),
      ).toMatchObject({
        resolution: 'resolved',
        to: 'packages/shared/src/index.ts',
        workspaceEvidence: 'explicit-workspace',
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
