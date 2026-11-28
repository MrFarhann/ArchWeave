import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';

it('exposes workspace-resolved source dependencies through CLI JSON', () => {
  const run = spawnSync(
    process.execPath,
    [
      path.resolve('packages/cli/dist/index.js'),
      'scan',
      path.resolve('fixtures/monorepo'),
      '--json',
    ],
    { encoding: 'utf8' },
  );
  expect(run.status, run.stderr).toBe(0);
  const result = JSON.parse(run.stdout);
  expect(result.edges).toContainEqual(
    expect.objectContaining({
      from: 'apps/api/src/index.ts',
      to: 'packages/shared/src/index.ts',
      specifier: '@fixture/shared',
      workspaceEvidence: 'explicit-workspace',
    }),
  );
});
