import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkWorkspace } from '../src/analysis-service.js';
import {
  buildGraphViewerModel,
  DEFAULT_GRAPH_HTML_FILE,
  renderGraphHtml,
  writeGraphHtml,
  writeGraphJson,
} from '../src/graph/html.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFixtureRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-graph-html-'));
  tempDirs.push(root);
  mkdirSync(path.join(root, 'src', 'feature'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'shared'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'graph-html-sample', version: '1.0.0' }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'archweave.config.json'),
    JSON.stringify({
      schemaVersion: 1,
      architecture: {
        preset: 'custom',
        modules: {
          feature: 'src/feature/**',
          shared: 'src/shared/**',
        },
        boundaries: [
          {
            from: 'feature',
            disallow: ['shared'],
            message: 'Boundary </script><img src=x onerror=alert(1)>',
          },
        ],
      },
      rules: {
        'no-forbidden-imports': 'error',
        'no-circular-dependencies': 'warn',
      },
    }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'shared', 'helper.ts'),
    "import { runFeature } from '../feature/entry.js';\nexport function formatValue(v: number): string { return String(v) + String(Boolean(runFeature)); }\n",
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'feature', 'entry.ts'),
    "import { formatValue } from '../shared/helper.js';\nexport function runFeature(): string { return formatValue(1); }\n",
    'utf8',
  );
  return root;
}

describe('offline HTML graph viewer and contained export', () => {
  it('renders deterministic offline HTML with CSP, escapes script payloads, and avoids innerHTML', async () => {
    const root = createFixtureRepo();
    const report = await checkWorkspace(root);

    const model = buildGraphViewerModel(report);
    expect(model.summary.files).toBe(2);
    expect(model.summary.cycles).toBe(1);
    expect(model.summary.errors).toBe(1);
    expect(model.files.map((f) => f.path)).toEqual([
      'src/feature/entry.ts',
      'src/shared/helper.ts',
    ]);

    const html1 = renderGraphHtml(report);
    const html2 = renderGraphHtml(report);
    expect(html1).toBe(html2);

    expect(html1).toContain("default-src 'none'");
    const urls = html1.match(/https?:\/\/[^\s"'<>\\]+/gi) ?? [];
    expect(urls.every((url) => url === 'http://www.w3.org/2000/svg')).toBe(
      true,
    );
    expect(html1).not.toContain('innerHTML');
    expect(html1).not.toContain('</script><img');
    expect(html1).toContain('\\u003c/script\\u003e\\u003cimg');
  });

  it('writes HTML and JSON safely within workspace and rejects traversal, sensitive paths, cache paths, and symlinks', async () => {
    const root = createFixtureRepo();
    const outside = mkdtempSync(path.join(os.tmpdir(), 'archweave-outside-'));
    tempDirs.push(outside);
    const report = await checkWorkspace(root);

    const defaultHtmlPath = await writeGraphHtml(root, report);
    expect(defaultHtmlPath).toBe(path.join(root, DEFAULT_GRAPH_HTML_FILE));
    expect(readFileSync(defaultHtmlPath, 'utf8')).toContain(
      'ArchWeave · Dependency Graph',
    );

    const customJsonPath = await writeGraphJson(
      root,
      { schemaVersion: 1, ok: true },
      'reports/graph.json',
    );
    expect(JSON.parse(readFileSync(customJsonPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      ok: true,
    });

    await expect(
      writeGraphHtml(root, report, '../escape.html'),
    ).rejects.toThrow('Invalid graph HTML path');
    await expect(
      writeGraphJson(root, {}, path.join(outside, 'abs.json')),
    ).rejects.toThrow('Invalid graph JSON path');
    await expect(writeGraphJson(root, {}, '.env.json')).rejects.toThrow(
      'Invalid graph JSON path',
    );
    await expect(
      writeGraphHtml(root, report, '.archweave/cache/graph.html'),
    ).rejects.toThrow('protected');
    await expect(
      writeGraphHtml(root, report, '.archweave/snapshots/graph.html'),
    ).rejects.toThrow('protected');

    const linkedDir = path.join(root, 'linked-out');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, linkedDir, 'dir');
      symlinkCreated = true;
    } catch {
      // Symlink creation may require Developer Mode on some Windows setups.
    }
    if (symlinkCreated) {
      await expect(
        writeGraphHtml(root, report, 'linked-out/graph.html'),
      ).rejects.toThrow('symlinked');
    }
  });
});
