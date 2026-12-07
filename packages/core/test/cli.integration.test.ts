import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path, { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const cli = resolve('packages/cli/dist/index.js');
const fixture = resolve('fixtures/typescript');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI integration', () => {
  for (const command of ['scan', 'graph']) {
    it(`${command} emits actual structured analysis`, () => {
      const run = spawnSync(
        process.execPath,
        [cli, command, fixture, '--json'],
        {
          encoding: 'utf8',
          // Starting Node alongside other integration-test workers can take
          // several seconds. Still bound a stuck child independently of Vitest.
          timeout: 30_000,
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
    }, 35_000);
  }

  it('graph writes JSON and offline HTML files safely with --output and --html', () => {
    const tempRoot = mkdtempSync(
      path.join(os.tmpdir(), 'archweave-cli-graph-'),
    );
    tempDirs.push(tempRoot);
    cpSync(fixture, tempRoot, { recursive: true });

    const humanRun = spawnSync(
      process.execPath,
      [cli, 'graph', tempRoot, '--output', 'reports/graph.json', '--html'],
      { encoding: 'utf8', timeout: 30_000 },
    );
    expect(humanRun.status, humanRun.stderr).toBe(0);
    expect(humanRun.stdout).toContain('JSON file:');
    expect(humanRun.stdout).toContain('HTML file:');

    const jsonOut = path.join(tempRoot, 'reports', 'graph.json');
    const htmlOut = path.join(tempRoot, '.archweave', 'graph.html');
    expect(existsSync(jsonOut)).toBe(true);
    expect(existsSync(htmlOut)).toBe(true);

    const parsed = JSON.parse(readFileSync(jsonOut, 'utf8'));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.files).toContain('src/index.ts');
    expect(parsed.graph.nodes.length).toBeGreaterThan(0);
    expect(parsed.cycles).toContainEqual(['src/greeting.ts', 'src/title.ts']);

    const html = readFileSync(htmlOut, 'utf8');
    expect(html).toContain('ArchWeave · Dependency Graph');
    expect(html).toContain('src/greeting.ts');
    expect(html).toContain('src/title.ts');

    const jsonModeRun = spawnSync(
      process.execPath,
      [
        cli,
        'graph',
        tempRoot,
        '--output',
        'out/graph.json',
        '--html',
        'out/graph.html',
        '--json',
      ],
      { encoding: 'utf8', timeout: 30_000 },
    );
    expect(jsonModeRun.status, jsonModeRun.stderr).toBe(0);
    const cliResult = JSON.parse(jsonModeRun.stdout);
    expect(cliResult).toMatchObject({
      schemaVersion: 1,
      outputFile: path.join(tempRoot, 'out', 'graph.json'),
      htmlFile: path.join(tempRoot, 'out', 'graph.html'),
      cycles: 1,
    });
    expect(existsSync(path.join(tempRoot, 'out', 'graph.html'))).toBe(true);

    const escapeRun = spawnSync(
      process.execPath,
      [cli, 'graph', tempRoot, '--html', '../escape.html'],
      { encoding: 'utf8', timeout: 30_000 },
    );
    expect(escapeRun.status).toBe(2);
  }, 45_000);
});
