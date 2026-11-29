import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverWorkspace } from '../src/workspace/index.js';

const temporary: string[] = [];

async function root(): Promise<string> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'archweave-workspace-'),
  );
  temporary.push(directory);
  return directory;
}

async function file(
  directory: string,
  relative: string,
  contents: string | object,
): Promise<void> {
  const location = path.join(directory, relative);
  await mkdir(path.dirname(location), { recursive: true });
  await writeFile(
    location,
    typeof contents === 'string' ? contents : JSON.stringify(contents),
  );
}

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('workspace discovery', () => {
  it('skips sensitive directories even when broad patterns match them', async () => {
    const directory = await root();
    await file(directory, 'package.json', { name: 'root', workspaces: ['**'] });
    await file(directory, 'apps/visible/package.json', { name: 'visible' });
    for (const sensitive of ['.ssh', '.gnupg', 'credentials', '.env.private']) {
      await file(
        directory,
        `${sensitive}/package.json`,
        '{ invalid private content',
      );
      await file(
        directory,
        `apps/${sensitive}/nested/package.json`,
        '{ invalid private content',
      );
    }
    const result = await discoverWorkspace(directory);
    expect(result.packages.map((item) => item.relativePath)).toEqual([
      '.',
      'apps/visible',
    ]);
  });
  it('discovers pnpm members and declared cross-package dependencies', async () => {
    const directory = await root();
    await file(directory, 'package.json', { name: 'root', private: true });
    await file(
      directory,
      'pnpm-workspace.yaml',
      "packages:\n  - 'apps/*'\n  - 'packages/**'\n  - '!packages/private/**'\n",
    );
    await file(directory, 'apps/web/package.json', {
      name: 'web',
      dependencies: { '@acme/types': 'workspace:*', external: '^1.0.0' },
      devDependencies: { '@acme/util': 'file:../../packages/util' },
    });
    await file(directory, 'packages/types/package.json', {
      name: '@acme/types',
      version: '1.0.0',
    });
    await file(directory, 'packages/util/package.json', { name: '@acme/util' });
    await file(directory, 'packages/private/hidden/package.json', {
      name: 'hidden',
    });
    await file(directory, 'packages/.next/generated/package.json', {
      name: 'generated',
    });
    await file(directory, 'packages/dist/generated/package.json', {
      name: 'dist-generated',
    });
    await file(directory, 'node_modules/accidental/package.json', {
      name: 'accidental',
    });
    const workspace = await discoverWorkspace(directory);
    expect(workspace.packages.map((item) => item.relativePath)).toEqual([
      '.',
      'apps/web',
      'packages/types',
      'packages/util',
    ]);
    expect(
      workspace.packages.find((item) => item.name === 'web')
        ?.internalDependencies,
    ).toEqual([
      {
        name: '@acme/types',
        specifier: 'workspace:*',
        section: 'dependencies',
        targetPath: 'packages/types',
        evidence: 'explicit-workspace',
      },
      {
        name: '@acme/util',
        specifier: 'file:../../packages/util',
        section: 'devDependencies',
        targetPath: 'packages/util',
        evidence: 'explicit-path',
      },
    ]);
    expect(workspace.warnings).toEqual([]);
  });

  it('supports package.json workspace objects and refuses ambiguous or external references', async () => {
    const directory = await root();
    await file(directory, 'package.json', {
      workspaces: { packages: ['packages/*'] },
    });
    await file(directory, 'packages/a/package.json', {
      name: 'a',
      dependencies: {
        duplicate: 'workspace:*',
        other: 'npm:other@1.0.0',
        third: 'file:../elsewhere',
      },
    });
    await file(directory, 'packages/b/package.json', { name: 'duplicate' });
    await file(directory, 'packages/c/package.json', { name: 'duplicate' });
    await file(directory, 'packages/d/package.json', { name: 'other' });
    await file(directory, 'packages/e/package.json', { name: 'third' });
    const workspace = await discoverWorkspace(directory);
    expect(
      workspace.packages.find((item) => item.name === 'a')
        ?.internalDependencies,
    ).toEqual([]);
    expect(workspace.warnings).toEqual([
      'Duplicate workspace package name "duplicate": packages/b, packages/c',
    ]);
  });

  it('reports malformed workspace configuration instead of silently omitting packages', async () => {
    const directory = await root();
    await file(directory, 'pnpm-workspace.yaml', 'packages: invalid');
    await expect(discoverWorkspace(directory)).rejects.toThrow(
      'Workspace packages must be an array',
    );
  });

  it('does not follow linked workspace directories', async () => {
    const directory = await root();
    const outside = await root();
    await file(directory, 'package.json', { workspaces: ['packages/*'] });
    await file(outside, 'package.json', { name: 'outside' });
    await mkdir(path.join(directory, 'packages'));
    await symlink(
      outside,
      path.join(directory, 'packages', 'linked'),
      'junction',
    );
    expect(
      (await discoverWorkspace(directory)).packages.map(
        (item) => item.relativePath,
      ),
    ).toEqual(['.']);
  });

  it('rejects linked workspace configuration files', async ({ skip }) => {
    const directory = await root();
    const outside = await root();
    await file(outside, 'package.json', { name: 'outside' });
    try {
      await symlink(
        path.join(outside, 'package.json'),
        path.join(directory, 'package.json'),
        'file',
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip();
      throw error;
    }
    await expect(discoverWorkspace(directory)).rejects.toThrow(
      'Refusing to read symlinked workspace configuration',
    );
  });

  it('fails explicitly when workspace configuration exceeds the input limit', async () => {
    const directory = await root();
    await file(
      directory,
      'pnpm-workspace.yaml',
      ' '.repeat(2 * 1024 * 1024 + 1),
    );
    await expect(discoverWorkspace(directory)).rejects.toThrow(
      'Workspace configuration exceeds 2097152 byte limit',
    );
  });

  it('fails explicitly rather than returning a partial workspace when traversal exceeds a limit', async () => {
    const directory = await root();
    await file(directory, 'package.json', { workspaces: ['packages/**'] });
    await file(directory, 'packages/first/package.json', { name: 'first' });
    await file(directory, 'packages/second/package.json', { name: 'second' });
    await expect(
      discoverWorkspace(directory, { maxEntries: 2 }),
    ).rejects.toThrow(
      'Workspace discovery exceeded maximum of 2 directory entries',
    );
    await expect(discoverWorkspace(directory, { maxDepth: 1 })).rejects.toThrow(
      'Workspace discovery exceeded maximum directory depth 1',
    );
    await expect(
      discoverWorkspace(directory, { maxEntries: 100_001 }),
    ).rejects.toThrow('limits must be integers');
  });
});
