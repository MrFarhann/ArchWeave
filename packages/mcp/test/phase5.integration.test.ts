import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_TOOL_CATALOG } from '../src/index.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createSampleRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-phase5-'));
  tempDirs.push(root);
  mkdirSync(path.join(root, 'src', 'feature'), { recursive: true });
  mkdirSync(path.join(root, 'src', 'shared'), { recursive: true });
  mkdirSync(path.join(root, '.ssh'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'mcp-phase5-sample', version: '1.0.0' }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'archweave.config.json'),
    JSON.stringify({
      schemaVersion: 1,
      architecture: {
        preset: 'layered',
        modules: {
          shared: 'src/shared/**',
          feature: 'src/feature/**',
        },
        boundaries: [{ from: 'shared', disallow: ['feature'] }],
      },
      rules: {
        'no-unresolved-imports': 'error',
        'no-forbidden-imports': 'error',
        'file-naming-convention': 'off',
      },
    }),
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'shared', 'helper.ts'),
    'export function formatValue(value: number): string { return String(value); }\n',
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'feature', 'service.ts'),
    "import { formatValue } from '../shared/helper.js';\nexport function runService(): string { return formatValue(7); }\n",
    'utf8',
  );
  writeFileSync(
    path.join(root, 'src', 'index.ts'),
    "import { runService } from './feature/service.js';\nexport const output = runService();\n",
    'utf8',
  );
  writeFileSync(
    path.join(root, '.ssh', 'secret.ts'),
    'export const superSecretToken = 42;\n',
    'utf8',
  );
  execFileSync('git', ['init', '-q', root], { stdio: 'ignore' });
  return root;
}

async function withClient<T>(
  args: string[],
  mode: 'auto' | 'legacy',
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client(
    { name: 'archweave-phase5-test', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args,
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    await client.close();
  }
}

describe('MCP Phase 5 efficiency, profiles, and progress', () => {
  it('exposes the full 21-tool catalog by default and 11 core tools with --tool-profile core', async () => {
    const root = createSampleRepo();
    const expectedCore = MCP_TOOL_CATALOG.filter((t) => t.tier === 'core').map(
      (t) => t.name,
    );
    expect(MCP_TOOL_CATALOG).toHaveLength(21);
    expect(expectedCore).toHaveLength(11);

    await withClient(
      [path.resolve('packages/mcp/dist/stdio.js'), root],
      'auto',
      async (client) => {
        const listed = await client.listTools();
        expect(listed.tools.map((t) => t.name)).toEqual(
          expect.arrayContaining(MCP_TOOL_CATALOG.map((t) => t.name)),
        );
        expect(listed.tools).toHaveLength(21);
      },
    );

    await withClient(
      [
        path.resolve('packages/cli/dist/index.js'),
        'mcp',
        'serve',
        root,
        '--tool-profile',
        'core',
      ],
      'auto',
      async (client) => {
        const listed = await client.listTools();
        const names = listed.tools.map((t) => t.name);
        expect(names).toHaveLength(11);
        expect(names.sort()).toEqual([...expectedCore].sort());
        expect(names).not.toContain('get_cache_status');
        expect(names).not.toContain('analyze_impact');

        const overview = await client.callTool({
          name: 'get_project_overview',
          arguments: {},
        });
        expect(overview.isError).not.toBe(true);
        expect(overview.structuredContent).toMatchObject({
          files: 3,
          analysis: { freshness: 'freshly-analyzed', complete: true },
        });
      },
    );
  }, 30000);

  it.each(['legacy', 'auto'] as const)(
    'emits monotonic sanitized notifications/progress in %s mode when requested',
    async (mode) => {
      const root = createSampleRepo();
      await withClient(
        [path.resolve('packages/mcp/dist/stdio.js'), root],
        mode,
        async (client) => {
          const events: Array<{
            progress: number;
            total?: number;
            message?: string;
          }> = [];
          const overview = await client.callTool(
            { name: 'get_project_overview', arguments: {} },
            {
              onprogress: (progress) => {
                events.push(progress);
              },
            },
          );
          expect(overview.isError).not.toBe(true);
          expect(events.length).toBeGreaterThanOrEqual(4);
          for (let index = 1; index < events.length; index++) {
            expect(events[index].progress).toBeGreaterThan(
              events[index - 1].progress,
            );
          }
          expect(events.every((e) => typeof e.message === 'string')).toBe(true);
          expect(JSON.stringify(events)).not.toContain('.ssh');

          const changeEvents: typeof events = [];
          const changed = await client.callTool(
            { name: 'validate_changes', arguments: { mode: 'changed' } },
            {
              onprogress: (progress) => {
                changeEvents.push(progress);
              },
            },
          );
          expect(changed.isError).not.toBe(true);
          expect(changeEvents.length).toBeGreaterThanOrEqual(2);
        },
      );
    },
    30000,
  );

  it('supports compact, standard, and detailed envelopes and preserves incomplete/redaction warnings', async () => {
    const root = createSampleRepo();
    await withClient(
      [path.resolve('packages/mcp/dist/stdio.js'), root],
      'auto',
      async (client) => {
        const compactCtx = await client.callTool({
          name: 'get_context_pack',
          arguments: { query: 'service', profile: 'compact' },
        });
        const standardCtx = await client.callTool({
          name: 'get_context_pack',
          arguments: { query: 'service', profile: 'standard' },
        });
        const detailedCtx = await client.callTool({
          name: 'get_context_pack',
          arguments: { query: 'service', profile: 'detailed' },
        });

        expect(compactCtx.structuredContent).toMatchObject({
          analysis: {
            freshness: expect.any(String),
            complete: true,
            sensitivePathsRedacted: false,
          },
          context: {
            profile: 'compact',
            tokenEstimate: {
              budgetTokens: 1500,
              method: 'json-chars-div-4-heuristic',
            },
          },
        });
        expect(
          (
            compactCtx.structuredContent as {
              analysis: Record<string, unknown>;
            }
          ).analysis.limitations,
        ).toBeUndefined();
        expect(
          (
            detailedCtx.structuredContent as {
              analysis: { limitations: string[] };
            }
          ).analysis.limitations.length,
        ).toBeGreaterThan(0);

        const compactLen = JSON.stringify(compactCtx.structuredContent).length;
        const standardLen = JSON.stringify(
          standardCtx.structuredContent,
        ).length;
        const detailedLen = JSON.stringify(
          detailedCtx.structuredContent,
        ).length;
        expect(compactLen).toBeLessThan(standardLen);
        expect(standardLen).toBeLessThan(detailedLen);

        const compactDeps = await client.callTool({
          name: 'get_dependencies',
          arguments: { file: 'src/index.ts', depth: 2, detail: 'compact' },
        });
        const standardDeps = await client.callTool({
          name: 'get_dependencies',
          arguments: { file: 'src/index.ts', depth: 2, detail: 'standard' },
        });
        const detailedDeps = await client.callTool({
          name: 'get_dependencies',
          arguments: { file: 'src/index.ts', depth: 2, detail: 'detailed' },
        });
        expect(
          JSON.stringify(compactDeps.structuredContent).length,
        ).toBeLessThan(JSON.stringify(standardDeps.structuredContent).length);
        expect(
          JSON.stringify(standardDeps.structuredContent).length,
        ).toBeLessThan(JSON.stringify(detailedDeps.structuredContent).length);
        expect(detailedDeps.structuredContent).toMatchObject({
          results: {
            items: expect.arrayContaining([
              expect.objectContaining({
                file: 'src/shared/helper.ts',
                path: expect.objectContaining({
                  nodes: expect.any(Array),
                  edges: expect.any(Array),
                }),
              }),
            ]),
          },
        });

        writeFileSync(
          path.join(root, 'oversized.ts'),
          'x'.repeat(2 * 1024 * 1024 + 1),
        );
        const incompleteRefresh = await client.callTool({
          name: 'refresh_project',
          arguments: {},
        });
        expect(incompleteRefresh.structuredContent).toMatchObject({
          analysis: {
            complete: false,
            incompleteWarning: expect.stringContaining('incomplete'),
          },
        });
      },
    );
  }, 30000);
});
