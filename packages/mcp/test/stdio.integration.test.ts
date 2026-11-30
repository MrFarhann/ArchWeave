import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';

describe('MCP stdio integration', () => {
  it('serves current symbols after a source-only session refresh', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-edit-'));
    writeFileSync(path.join(root, 'entry.ts'), "import './leaf';\n");
    const leaf = path.join(root, 'leaf.ts');
    writeFileSync(leaf, 'export const previousName = 1;\n');
    const client = new Client({ name: 'archweave-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('packages/mcp/dist/stdio.js'), root],
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      expect(
        (
          await client.callTool({
            name: 'search_symbols',
            arguments: { query: 'previousName' },
          })
        ).structuredContent,
      ).toMatchObject({ symbols: { total: 1 } });
      writeFileSync(leaf, 'export const currentName = 2;\n');
      expect(
        (
          await client.callTool({
            name: 'search_symbols',
            arguments: { query: 'currentName' },
          })
        ).structuredContent,
      ).toMatchObject({
        analysis: { freshness: 'freshly-analyzed' },
        symbols: { total: 1 },
      });
      expect(
        (
          await client.callTool({
            name: 'search_symbols',
            arguments: { query: 'previousName' },
          })
        ).structuredContent,
      ).toMatchObject({ symbols: { total: 0 } });
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

  it('automatically refreshes findings and never accepts staged contents it did not analyze', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-fresh-'));
    const source = path.join(root, 'index.ts');
    const config = path.join(root, 'archweave.config.json');
    writeFileSync(
      config,
      JSON.stringify({
        schemaVersion: 1,
        rules: { 'no-unresolved-imports': 'error' },
      }),
    );
    writeFileSync(source, 'export const value = 1;\n');
    execFileSync('git', ['init', '-q', root], { stdio: 'ignore' });
    const client = new Client({ name: 'archweave-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('packages/mcp/dist/stdio.js'), root],
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      expect(
        (await client.callTool({ name: 'get_violations', arguments: {} }))
          .structuredContent,
      ).toMatchObject({ summary: { passed: true } });
      writeFileSync(source, "import './missing';\nexport const value = 1;\n");
      expect(
        (await client.callTool({ name: 'get_violations', arguments: {} }))
          .structuredContent,
      ).toMatchObject({
        analysis: { freshness: 'freshly-analyzed' },
        violations: { total: 1 },
        summary: { passed: false },
      });
      execFileSync('git', ['-C', root, 'add', 'index.ts']);
      writeFileSync(source, 'export const value = 1;\n');
      const staged = await client.callTool({
        name: 'validate_changes',
        arguments: { mode: 'staged' },
      });
      expect(staged.structuredContent).toMatchObject({
        accepted: null,
        currentViolations: { total: 0 },
        limitations: expect.arrayContaining([
          expect.stringContaining('Staged content was not analyzed'),
        ]),
      });
      writeFileSync(source, "import './missing';\nexport const value = 1;\n");
      writeFileSync(
        config,
        JSON.stringify({
          schemaVersion: 1,
          rules: { 'no-unresolved-imports': 'off' },
        }),
      );
      expect(
        (await client.callTool({ name: 'get_violations', arguments: {} }))
          .structuredContent,
      ).toMatchObject({
        analysis: { freshness: 'freshly-analyzed' },
        violations: { total: 0 },
      });
      rmSync(source);
      expect(
        (await client.callTool({ name: 'get_project_overview', arguments: {} }))
          .structuredContent,
      ).toMatchObject({
        files: 0,
        analysis: { freshness: 'freshly-analyzed' },
      });
      // A directory beyond the verification depth limit must fail closed instead of
      // returning the previous, apparently current, zero-file overview.
      mkdirSync(path.join(root, ...Array<string>(66).fill('d')), {
        recursive: true,
      });
      const unverifiable = await client
        .callTool({ name: 'get_project_overview', arguments: {} })
        .catch(() => ({ isError: true }));
      expect(unverifiable.isError).toBe(true);
      expect(
        'structuredContent' in unverifiable && unverifiable.structuredContent,
      ).toBeFalsy();
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

  it('runs the CLI initialization and real MCP violation-to-fix workflow', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-e2e-'));
    const cli = path.resolve('packages/cli/dist/index.js');
    const featureA = path.join(root, 'src/features/a/index.ts');
    const featureB = path.join(root, 'src/features/b/index.ts');
    mkdirSync(path.dirname(featureA), { recursive: true });
    mkdirSync(path.dirname(featureB), { recursive: true });
    writeFileSync(featureA, 'export const a = 1;\n');
    writeFileSync(featureB, 'export const b = 2;\n');
    execFileSync('git', ['init', '-q', root], { stdio: 'ignore' });
    const init = spawnSync(
      process.execPath,
      [cli, 'init', root, '--preset', 'feature-based', '--yes', '--json'],
      { encoding: 'utf8' },
    );
    expect(init.status, init.stderr).toBe(0);
    const client = new Client({ name: 'archweave-e2e', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, 'mcp', 'serve', root],
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      expect(
        (await client.callTool({ name: 'get_project_overview', arguments: {} }))
          .isError,
      ).not.toBe(true);
      const context = await client.callTool({
        name: 'get_context_pack',
        arguments: { targetFiles: ['src/features/a/index.ts'] },
      });
      expect(context.structuredContent).toMatchObject({
        context: {
          files: expect.arrayContaining([
            expect.objectContaining({ file: 'src/features/a/index.ts' }),
          ]),
        },
      });
      expect(
        (await client.callTool({ name: 'get_architecture', arguments: {} }))
          .structuredContent,
      ).toMatchObject({ preset: 'feature-based' });
      writeFileSync(
        featureA,
        "import { b } from '../b/index.js';\nexport const a = b;\n",
      );
      const impact = await client.callTool({
        name: 'analyze_impact',
        arguments: { file: 'src/features/b/index.ts' },
      });
      expect(impact.structuredContent).toMatchObject({
        results: {
          items: expect.arrayContaining([
            expect.objectContaining({ file: 'src/features/a/index.ts' }),
          ]),
        },
      });
      const violations = await client.callTool({
        name: 'get_violations',
        arguments: {},
      });
      expect(violations.structuredContent).toMatchObject({
        summary: { passed: false },
        violations: { total: expect.any(Number) },
      });
      const changes = await client.callTool({
        name: 'validate_changes',
        arguments: {},
      });
      expect(changes.structuredContent).toMatchObject({
        accepted: null,
        violationsAffectingChanges: { total: expect.any(Number) },
      });
      writeFileSync(featureA, 'export const a = 1;\n');
      expect(
        (await client.callTool({ name: 'get_violations', arguments: {} }))
          .structuredContent,
      ).toMatchObject({ summary: { passed: true } });
      const check = spawnSync(
        process.execPath,
        [cli, 'check', root, '--json'],
        { encoding: 'utf8' },
      );
      expect(check.status, check.stderr).toBe(0);
      expect(JSON.parse(check.stdout).passed).toBe(true);
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

  it('does not disclose malformed configuration content in tool errors', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-secret-'));
    writeFileSync(
      path.join(root, 'archweave.config.json'),
      '{"secret":"confidential-abcdef", broken }',
    );
    writeFileSync(path.join(root, 'index.ts'), 'export const ok = 1;');
    const client = new Client({ name: 'archweave-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('packages/mcp/dist/stdio.js'), root],
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      const result = await client
        .callTool({ name: 'get_project_overview', arguments: {} })
        .catch((error: unknown) => ({ isError: true, message: String(error) }));
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain('confidential-abcdef');
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

  it('filters sensitive-directory source records from MCP results', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-private-'));
    mkdirSync(path.join(root, '.ssh'));
    writeFileSync(
      path.join(root, '.ssh', 'private.ts'),
      'export const hiddenKeySymbol = 1;',
    );
    writeFileSync(path.join(root, 'index.ts'), 'export const ok = 1;');
    const client = new Client({ name: 'archweave-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('packages/mcp/dist/stdio.js'), root],
      stderr: 'pipe',
    });
    try {
      await client.connect(transport);
      const found = await client.callTool({
        name: 'search_symbols',
        arguments: { query: 'hiddenKeySymbol' },
      });
      expect(found.structuredContent).toMatchObject({ symbols: { items: [] } });
      expect(JSON.stringify(found)).not.toContain('.ssh/private.ts');
      const context = await client.callTool({
        name: 'get_context_pack',
        arguments: { query: 'hiddenKeySymbol' },
      });
      expect(JSON.stringify(context)).not.toContain('.ssh/private.ts');
      expect(context.structuredContent).toMatchObject({
        analysis: { sensitivePathsRedacted: expect.any(Boolean) },
      });
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

  it.each(['legacy', 'auto'] as const)(
    'serves %s clients with validated inputs, bounded output and explicit freshness',
    async (mode) => {
      const parent = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-'));
      const root = path.join(parent, 'workspace');
      const outside = path.join(parent, 'outside');
      mkdirSync(root);
      mkdirSync(outside);
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'fixture' }),
      );
      writeFileSync(
        path.join(root, 'archweave.config.json'),
        JSON.stringify({
          schemaVersion: 1,
          architecture: {
            modules: { utilities: 'helper.ts', app: 'index.ts' },
          },
          rules: { 'no-unresolved-imports': 'error' },
        }),
      );
      writeFileSync(
        path.join(root, 'index.ts'),
        "import { helper } from './helper';\nexport const entry = helper;\n",
      );
      writeFileSync(path.join(root, 'helper.ts'), 'export const helper = 1;\n');
      writeFileSync(
        path.join(outside, 'secret.ts'),
        'export const secret = 1;',
      );
      symlinkSync(outside, path.join(root, 'escape'), 'junction');
      execFileSync('git', ['init', '-q', root], { stdio: 'ignore' });
      writeFileSync(path.join(root, '.env.local'), 'MCP_SECRET=hidden');
      const client = new Client(
        { name: 'archweave-test', version: '1.0.0' },
        { versionNegotiation: { mode } },
      );
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve('packages/mcp/dist/stdio.js'), root],
        stderr: 'pipe',
      });
      try {
        await client.connect(transport);
        if (mode === 'auto') expect(client.getDiscoverResult()).toBeDefined();
        const tools = await client.listTools();
        expect(tools.tools.map((tool) => tool.name)).toContain(
          'get_project_overview',
        );
        expect(tools.tools.map((tool) => tool.name)).toContain(
          'refresh_project',
        );
        const overview = await client.callTool({
          name: 'get_project_overview',
          arguments: {},
        });
        expect(overview.isError).not.toBe(true);
        expect(overview.structuredContent).toMatchObject({
          files: 2,
          analysis: { freshness: 'freshly-analyzed', complete: true },
        });
        const unchangedOverview = await client.callTool({
          name: 'get_project_overview',
          arguments: {},
        });
        expect(unchangedOverview.structuredContent).toMatchObject({
          files: 2,
          analysis: {
            freshness: 'fresh',
            execution: { analysisMode: 'reused' },
          },
        });
        const found = await client.callTool({
          name: 'search_symbols',
          arguments: { query: 'helper', limit: 1 },
        });
        expect(found.structuredContent).toMatchObject({
          symbols: { total: 1 },
          analysis: { freshness: 'fresh' },
        });
        const dependencies = await client.callTool({
          name: 'get_dependencies',
          arguments: { file: 'index.ts' },
        });
        expect(dependencies.structuredContent).toMatchObject({
          file: 'index.ts',
          results: { total: 1, items: [{ file: 'helper.ts' }] },
        });
        const context = await client.callTool({
          name: 'get_context_pack',
          arguments: { query: 'helper', maxFiles: 1 },
        });
        expect(context.isError).not.toBe(true);
        expect(context.structuredContent).toMatchObject({
          context: {
            task: 'helper',
            files: expect.arrayContaining([
              expect.objectContaining({ file: 'helper.ts' }),
            ]),
          },
          analysis: { freshness: 'fresh' },
        });
        const shallow = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            targetFiles: ['index.ts'],
            traversalDepth: 0,
            includeTests: false,
          },
        });
        expect(shallow.structuredContent).toMatchObject({
          context: { files: [expect.objectContaining({ file: 'index.ts' })] },
        });
        const expanded = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            targetFiles: ['index.ts'],
            traversalDepth: 1,
            includeTests: false,
          },
        });
        expect(expanded.structuredContent).toMatchObject({
          context: {
            files: expect.arrayContaining([
              expect.objectContaining({ file: 'helper.ts' }),
            ]),
          },
        });
        const excessiveDepth = await client
          .callTool({
            name: 'get_context_pack',
            arguments: { query: 'helper', traversalDepth: 6 },
          })
          .catch(() => ({ isError: true }));
        expect(excessiveDepth.isError).toBe(true);
        const noSignals = await client.callTool({
          name: 'get_context_pack',
          arguments: {
            query: 'helper',
            rankingWeights: {
              path: 0,
              exactSymbol: 0,
              partialSymbol: 0,
              package: 0,
              module: 0,
              layer: 0,
              feature: 0,
              domain: 0,
              dependency: 0,
              dependent: 0,
              test: 0,
            },
          },
        });
        expect(noSignals.structuredContent).toMatchObject({
          context: { files: [] },
        });
        for (const rankingWeights of [{ path: 1001 }, { unknown: 1 }]) {
          const rejected = await client
            .callTool({
              name: 'get_context_pack',
              arguments: { query: 'helper', rankingWeights },
            })
            .catch(() => ({ isError: true }));
          expect(rejected.isError).toBe(true);
        }
        const moduleContext = await client.callTool({
          name: 'get_module_context',
          arguments: { file: 'index.ts', maxFiles: 1 },
        });
        expect(moduleContext.structuredContent).toMatchObject({
          context: {
            files: expect.arrayContaining([
              expect.objectContaining({ file: 'index.ts' }),
            ]),
          },
        });
        const fileArchitecture = await client.callTool({
          name: 'get_architecture',
          arguments: { file: 'index.ts' },
        });
        expect(fileArchitecture.structuredContent).toMatchObject({
          scope: 'file',
          classification: {
            file: 'index.ts',
            module: 'app',
            effectiveRules: expect.arrayContaining([
              expect.objectContaining({
                ruleId: 'no-unresolved-imports',
                severity: 'error',
              }),
            ]),
          },
        });
        const moduleQuery = await client.callTool({
          name: 'get_module_context',
          arguments: { module: 'utilities' },
        });
        expect(moduleQuery.structuredContent).toMatchObject({
          selection: { method: 'heuristic-query' },
          context: {
            files: expect.arrayContaining([
              expect.objectContaining({ file: 'helper.ts' }),
            ]),
          },
        });
        for (const argumentsValue of [
          {},
          { file: 'index.ts', query: 'utilities' },
        ]) {
          const invalid = await client
            .callTool({ name: 'get_module_context', arguments: argumentsValue })
            .catch(() => ({ isError: true }));
          expect(invalid.isError).toBe(true);
        }
        const location = await client.callTool({
          name: 'suggest_file_location',
          arguments: {
            packagePath: '.',
            module: 'utilities',
            entityType: 'helper',
            proposedName: 'new-helper',
            maxResults: 3,
          },
        });
        expect(location.structuredContent).toMatchObject({
          result: {
            suggestions: expect.arrayContaining([
              expect.objectContaining({ file: 'new-helper.ts' }),
            ]),
          },
        });
        const similar = await client.callTool({
          name: 'get_similar_modules',
          arguments: { sourceFile: 'index.ts' },
        });
        expect(similar.structuredContent).toMatchObject({
          result: { source: '.::app', modules: expect.any(Array) },
        });
        const similarQuery = await client.callTool({
          name: 'get_similar_modules',
          arguments: { query: 'helper' },
        });
        expect(similarQuery.structuredContent).toMatchObject({
          result: {
            resolution: {
              method: 'ranked-query',
              inputKind: 'query',
              selectedFile: 'helper.ts',
            },
          },
        });
        const invalidSimilar = await client
          .callTool({
            name: 'get_similar_modules',
            arguments: { sourceFile: 'index.ts', query: 'helper' },
          })
          .catch(() => ({ isError: true }));
        expect(invalidSimilar.isError).toBe(true);
        const changed = await client.callTool({
          name: 'validate_changes',
          arguments: { mode: 'changed', limit: 30 },
        });
        expect(changed.structuredContent).toMatchObject({
          accepted: null,
          analysisFreshness: 'session-snapshot',
          changesFullyAssessed: false,
          submodulesPresent: false,
          baseline: null,
          redactedChanges: 1,
        });
        expect(JSON.stringify(changed)).not.toContain('MCP_SECRET');
        expect(JSON.stringify(changed)).not.toContain('.env.local');
        for (const file of [
          '../outside/secret.ts',
          'escape/secret.ts',
          '.env.local',
          '.git-credentials',
          'id_rsa',
          'id_dsa',
          'id_ecdsa',
          'id_ed25519',
        ]) {
          const rejected = await client
            .callTool({ name: 'get_dependencies', arguments: { file } })
            .catch(() => ({ isError: true }));
          expect(rejected.isError).toBe(true);
        }
        for (const sensitive of [
          '.git-credentials',
          'id_rsa',
          'id_dsa',
          'id_ecdsa',
          'id_ed25519',
        ]) {
          const filtered = await client.callTool({
            name: 'get_context_pack',
            arguments: { query: sensitive },
          });
          expect(JSON.stringify(filtered)).not.toContain(sensitive);
          expect(filtered.structuredContent).toMatchObject({
            analysis: { sensitivePathsRedacted: true },
          });
        }
        const invalidLimit = await client
          .callTool({
            name: 'search_symbols',
            arguments: { query: 'helper', limit: 101 },
          })
          .catch(() => ({ isError: true }));
        expect(invalidLimit.isError).toBe(true);
        writeFileSync(path.join(root, 'new.ts'), 'export const added = 1;\n');
        const updated = await client.callTool({
          name: 'get_project_overview',
          arguments: {},
        });
        expect(updated.structuredContent).toMatchObject({
          files: 3,
          analysis: { freshness: 'freshly-analyzed' },
        });
        const refresh = await client.callTool({
          name: 'refresh_project',
          arguments: {},
        });
        expect(refresh.structuredContent).toMatchObject({
          files: 3,
          analysis: { freshness: 'freshly-analyzed' },
        });
        writeFileSync(
          path.join(root, 'new.ts'),
          "import './missing';\nexport const added = 1;\n",
        );
        const ruleList = await client.callTool({
          name: 'get_rules',
          arguments: { limit: 100 },
        });
        expect(ruleList.structuredContent).toMatchObject({
          rules: {
            items: expect.arrayContaining([
              expect.objectContaining({
                id: 'no-unresolved-imports',
                activeSomewhere: true,
              }),
            ]),
          },
        });
        const issues = await client.callTool({
          name: 'get_violations',
          arguments: {},
        });
        expect(issues.structuredContent).toMatchObject({
          violations: {
            items: expect.arrayContaining([
              expect.objectContaining({
                ruleId: 'no-unresolved-imports',
                file: 'new.ts',
              }),
            ]),
          },
          summary: { passed: false },
        });
        const changeFindings = await client.callTool({
          name: 'validate_changes',
          arguments: { mode: 'changed', limit: 1 },
        });
        expect(changeFindings.structuredContent).toMatchObject({
          accepted: null,
          analysisFreshness: 'session-snapshot',
          violationsAffectingChanges: {
            total: 1,
            items: [
              expect.objectContaining({
                reason: 'changed-file',
                violation: expect.objectContaining({
                  ruleId: 'no-unresolved-imports',
                  file: 'new.ts',
                }),
              }),
            ],
          },
        });
        expect(JSON.stringify(changeFindings)).not.toContain(
          'Unresolved module:',
        );
        const baselineCreate = spawnSync(
          process.execPath,
          [
            path.resolve('packages/cli/dist/index.js'),
            'baseline',
            'create',
            root,
            '--json',
          ],
          { encoding: 'utf8' },
        );
        expect(baselineCreate.status, baselineCreate.stderr).toBe(0);
        writeFileSync(
          path.join(root, 'new.ts'),
          "import './missing';\nimport './another-missing';\nexport const added = 1;\n",
        );
        const baselined = await client.callTool({
          name: 'validate_changes',
          arguments: { mode: 'changed', useBaseline: true, limit: 30 },
        });
        expect(baselined.structuredContent).toMatchObject({
          accepted: null,
          currentViolations: { total: 2 },
          baseline: {
            basis: 'architecture-baseline',
            verification: 'analysis-verified-baseline-read-at-call-time',
            compatible: true,
            counts: { existing: 1, new: 1, resolved: 0, stale: 0 },
          },
        });
        expect(JSON.stringify(baselined)).not.toContain('Unresolved module:');
        writeFileSync(path.join(root, 'new.ts'), 'export const added = 1;\n');
        const fixed = await client.callTool({
          name: 'get_violations',
          arguments: {},
        });
        expect(fixed.structuredContent).toMatchObject({
          violations: { total: 0 },
          summary: { passed: true },
        });
        writeFileSync(
          path.join(root, 'oversized.ts'),
          'x'.repeat(2 * 1024 * 1024 + 1),
        );
        const incomplete = await client.callTool({
          name: 'refresh_project',
          arguments: {},
        });
        expect(incomplete.structuredContent).toMatchObject({
          analysis: { complete: false },
        });
        const violations = await client.callTool({
          name: 'get_violations',
          arguments: {},
        });
        expect(violations.structuredContent).toMatchObject({
          analysis: { complete: false },
          summary: { passed: false },
        });
      } finally {
        await client.close();
        rmSync(parent, { recursive: true, force: true });
      }
    },
    30000,
  );
});
