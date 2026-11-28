import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cli = resolve('packages/cli/dist/index.js');
const fixture = resolve('fixtures/typescript');

describe('CLI integration', () => {
  for (const command of ['scan', 'graph']) {
    it(`${command} emits actual structured analysis`, () => {
      const run = spawnSync(
        process.execPath,
        [cli, command, fixture, '--json'],
        {
          encoding: 'utf8',
        },
      );

      expect(run.status, run.stderr).toBe(0);
      const result = JSON.parse(run.stdout);
      expect(result.schemaVersion).toBe(1);
      expect(result.files).toContain('src/index.ts');
      expect(result.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: 'src/index.ts',
            to: 'src/domain/customer.ts',
            kind: 'type-import',
          }),
        ]),
      );
      expect(result.cycles).toContainEqual(['src/greeting.ts', 'src/title.ts']);
    });
  }
});
