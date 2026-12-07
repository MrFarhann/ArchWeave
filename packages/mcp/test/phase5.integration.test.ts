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

  it('keeps MCP detail and context profile independent without overriding one another', async () => {
    const root = createSampleRepo();
    await withClient(
      [path.resolve('packages/mcp/dist/stdio.js'), root],
      'auto',
      async (client) => {
        const compactContextDetailedEnvelope = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            query: 'service',
            profile: 'compact',
            detail: 'detailed',
          },
        });
        const sc1 = compactContextDetailedEnvelope.structuredContent as {
          analysis: { analyzedAt?: string; limitations?: string[] };
          context: {
            profile: string;
            tokenEstimate: { budgetTokens: number };
            files: Array<Record<string, unknown>>;
          };
        };
        expect(sc1.context.profile).toBe('compact');
        expect(sc1.context.tokenEstimate.budgetTokens).toBe(1500);
        expect(
          sc1.context.files.every(
            (file) =>
              file.score === undefined &&
              file.relevanceReason === undefined &&
              file.effectiveRules === undefined,
          ),
        ).toBe(true);
        expect(typeof sc1.analysis.analyzedAt).toBe('string');
        expect((sc1.analysis.limitations ?? []).length).toBeGreaterThan(0);

        const detailedContextCompactEnvelope = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            query: 'service',
            profile: 'detailed',
            detail: 'compact',
          },
        });
        const sc2 = detailedContextCompactEnvelope.structuredContent as {
          analysis: { analyzedAt?: string; limitations?: string[] };
          context: {
            profile: string;
            tokenEstimate: { budgetTokens: number };
            limitations: string[];
            files: Array<Record<string, unknown>>;
          };
        };
        expect(sc2.context.profile).toBe('detailed');
        expect(sc2.context.tokenEstimate.budgetTokens).toBe(8000);
        expect(
          sc2.context.files.every((file) => typeof file.score === 'number'),
        ).toBe(true);
        expect(sc2.context.limitations.length).toBeGreaterThanOrEqual(3);
        expect(sc2.analysis.analyzedAt).toBeUndefined();
        expect(sc2.analysis.limitations).toBeUndefined();

        const defaultProfileCompactEnvelope = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            query: 'service',
            detail: 'compact',
          },
        });
        const sc3 = defaultProfileCompactEnvelope.structuredContent as {
          analysis: { limitations?: string[] };
          context: {
            profile: string;
            tokenEstimate: { budgetTokens: number };
          };
        };
        expect(sc3.context.profile).toBe('standard');
        expect(sc3.context.tokenEstimate.budgetTokens).toBe(4000);
        expect(sc3.analysis.limitations).toBeUndefined();

        const moduleCtx = await client.callTool({
          name: 'get_module_context',
          arguments: {
            file: 'src/feature/service.ts',
            profile: 'compact',
            detail: 'detailed',
          },
        });
        const sc4 = moduleCtx.structuredContent as {
          analysis: { limitations?: string[] };
          context: {
            profile: string;
            tokenEstimate: { budgetTokens: number };
          };
        };
        expect(sc4.context.profile).toBe('compact');
        expect(sc4.context.tokenEstimate.budgetTokens).toBe(1500);
        expect((sc4.analysis.limitations ?? []).length).toBeGreaterThan(0);
      },
    );
  }, 30000);

  it('exercises all 21 tools in the default all tool profile without silent capability loss', async () => {
    const root = createSampleRepo();
    await withClient(
      [path.resolve('packages/mcp/dist/stdio.js'), root],
      'auto',
      async (client) => {
        const listed = await client.listTools();
        const listedNames = listed.tools.map((t) => t.name);
        expect(listedNames).toHaveLength(21);

        const symbolsResult = await client.callTool({
          name: 'search_symbols',
          arguments: { query: 'runService' },
        });
        expect(symbolsResult.isError).not.toBe(true);
        const symbolId = (
          symbolsResult.structuredContent as {
            symbols: { items: Array<{ id: string }> };
          }
        ).symbols.items[0]?.id;
        expect(typeof symbolId).toBe('string');

        const invocations: Array<[string, Record<string, unknown>]> = [
          ['get_project_overview', {}],
          ['refresh_project', {}],
          ['get_workspace_packages', {}],
          ['get_frameworks', {}],
          ['get_architecture', {}],
          ['get_rules', {}],
          ['get_violations', {}],
          ['search_symbols', { query: 'runService' }],
          ['get_symbol', { id: symbolId }],
          ['get_context_pack', { query: 'service' }],
          ['get_module_context', { file: 'src/feature/service.ts' }],
          ['get_dependencies', { file: 'src/index.ts' }],
          ['get_dependents', { file: 'src/shared/helper.ts' }],
          ['analyze_impact', { file: 'src/shared/helper.ts' }],
          [
            'get_dependency_path',
            { from: 'src/index.ts', to: 'src/shared/helper.ts' },
          ],
          ['get_baseline_status', {}],
          [
            'suggest_file_location',
            {
              packagePath: '.',
              module: 'feature',
              entityType: 'service',
              proposedName: 'billing-service',
            },
          ],
          ['get_similar_modules', { sourceFile: 'src/feature/service.ts' }],
          ['validate_changes', { mode: 'changed' }],
          ['get_index_status', {}],
          ['get_cache_status', {}],
        ];
        expect(invocations.map(([name]) => name).sort()).toEqual(
          [...listedNames].sort(),
        );

        for (const [name, args] of invocations) {
          const response = await client.callTool({ name, arguments: args });
          expect(response.isError, `${name} returned an error`).not.toBe(true);
          expect(
            response.structuredContent,
            `${name} missing structuredContent`,
          ).toBeDefined();
        }
      },
    );
  }, 30000);
});
