import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('framework workspace CLI integration', () => {
  it('selects composed adapters independently for each workspace package', () => {
    const run = spawnSync(
      process.execPath,
      [
        resolve('packages/cli/dist/index.js'),
        'scan',
        resolve('fixtures/framework-workspace'),
        '--json',
      ],
      { encoding: 'utf8' },
    );
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    const packages = result.workspace.packages as Array<{
      path: string;
      adapters: Array<{ adapter: string; files: string[] }>;
      dependencies: Array<{ targetPath: string }>;
    }>;
    const storefront = packages.find((item) => item.path === 'apps/storefront');
    const customer = packages.find((item) => item.path === 'apps/customer');
    const shared = packages.find(
      (item) => item.path === 'packages/shared-types',
    );
    expect(storefront?.adapters.map((adapter) => adapter.adapter)).toEqual([
      'typescript',
      'react',
      'nextjs',
    ]);
    expect(customer?.adapters.map((adapter) => adapter.adapter)).toEqual([
      'typescript',
      'vue',
      'nuxt',
    ]);
    expect(shared?.adapters.map((adapter) => adapter.adapter)).toEqual([
      'typescript',
    ]);
    expect(
      storefront?.adapters.find((adapter) => adapter.adapter === 'nextjs')
        ?.files,
    ).toContain('app/page.tsx');
    expect(
      customer?.adapters.find((adapter) => adapter.adapter === 'vue')?.files,
    ).toContain('pages/index.vue');
    expect(storefront?.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetPath: 'packages/shared-types' }),
      ]),
    );
    expect(customer?.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetPath: 'packages/shared-types' }),
      ]),
    );
  });
});
