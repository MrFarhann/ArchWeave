import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(dir, '../..');
const require = createRequire(import.meta.url);
const mcpPaths = [path.join(repoRoot, 'packages/mcp')];
const { Client } = await import(
  pathToFileURL(
    require.resolve('@modelcontextprotocol/client', { paths: mcpPaths }),
  ).href
);
const { StdioClientTransport } = await import(
  pathToFileURL(
    require.resolve('@modelcontextprotocol/client/stdio', { paths: mcpPaths }),
  ).href
);
const fixtureSource = path.join(
  repoRoot,
  'benchmarks/context-retrieval/fixture',
);
const mcpEntry = path.join(repoRoot, 'packages/mcp/dist/stdio.js');
const cliEntry = path.join(repoRoot, 'packages/cli/dist/index.js');

function estimateTokensHeuristic(chars) {
  return Math.ceil(chars / 4);
}

function parseArgs(argv) {
  let detail;
  let toolProfile;
  let matrix = false;
  let out;
  let baseline;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--matrix') {
      matrix = true;
      continue;
    }
    if (arg === '--detail') {
      detail = argv[++i];
      if (!['compact', 'standard', 'detailed'].includes(detail ?? '')) {
        throw new Error('Invalid --detail; expected compact|standard|detailed');
      }
    } else if (arg === '--tool-profile') {
      toolProfile = argv[++i];
      if (!['all', 'core'].includes(toolProfile ?? '')) {
        throw new Error('Invalid --tool-profile; expected all|core');
      }
    } else if (arg === '--out') {
      out = argv[++i];
      if (!out) throw new Error('Missing --out path');
    } else if (arg === '--baseline') {
      baseline = argv[++i];
      if (!baseline) throw new Error('Missing --baseline path');
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { detail, toolProfile, matrix, out, baseline };
}

function detectTruncated(structured) {
  if (!structured || typeof structured !== 'object') return false;
  if (structured.truncated === true) return true;
  for (const value of Object.values(structured)) {
    if (value && typeof value === 'object' && value.truncated === true) {
      return true;
    }
  }
  return false;
}

function setupWorkspaceState() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archweave-mcp-bench-'));
  cpSync(fixtureSource, root, { recursive: true });
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'Benchmark');
  git('config', 'user.email', 'benchmark@example.invalid');
  git('add', '.');
  git('commit', '-q', '-m', 'initial');

  const baselineRun = spawnSync(
    process.execPath,
    [cliEntry, 'baseline', 'create', root, '--json'],
    { encoding: 'utf8' },
  );
  if (baselineRun.status !== 0) {
    throw new Error(`Baseline creation failed: ${baselineRun.stderr}`);
  }

  writeFileSync(
    path.join(root, 'src/features/checkout/checkout.ts'),
    "import { chargePayment } from '../payments/index.js';\nexport function checkout(amount: number): string {\n  return chargePayment(amount + 1);\n}\n",
    'utf8',
  );
  return root;
}

async function runSingle(detail, toolProfile) {
  const workspace = setupWorkspaceState();
  const serverArgs = [mcpEntry, workspace];
  if (toolProfile) {
    serverArgs.push('--tool-profile', toolProfile);
  }
  const client = new Client({ name: 'archweave-mcp-bench', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: serverArgs,
    stderr: 'pipe',
  });

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const toolsJson = JSON.stringify(listed.tools);
    const perToolDefs = listed.tools
      .map((tool) => {
        const serialized = JSON.stringify(tool);
        const descBytes = Buffer.byteLength(tool.description ?? '', 'utf8');
        const schemaBytes = Buffer.byteLength(
          JSON.stringify(tool.inputSchema ?? {}),
          'utf8',
        );
        return {
          name: tool.name,
          definitionBytes: Buffer.byteLength(serialized, 'utf8'),
          descriptionBytes: descBytes,
          inputSchemaBytes: schemaBytes,
          estimatedTokensHeuristic: estimateTokensHeuristic(serialized.length),
        };
      })
      .sort((a, b) => b.definitionBytes - a.definitionBytes);

    const registeredNames = new Set(listed.tools.map((t) => t.name));
    const supportsDetail = (toolName) => {
      const def = listed.tools.find((t) => t.name === toolName);
      const props = def?.inputSchema?.properties;
      return Boolean(props && ('detail' in props || 'profile' in props));
    };

    const symbolsResult = await client.callTool({
      name: 'search_symbols',
      arguments: { query: 'Payment' },
    });
    const firstSymbolId =
      symbolsResult.structuredContent?.symbols?.items?.[0]?.id;

    const withDetail = (toolName, args) => {
      if (!detail || !supportsDetail(toolName)) return args;
      const def = listed.tools.find((t) => t.name === toolName);
      const props = def?.inputSchema?.properties ?? {};
      const next = { ...args };
      if ('detail' in props) next.detail = detail;
      if ('profile' in props) next.profile = detail;
      return next;
    };

    const calls = [
      ['get_project_overview', {}],
      ['get_workspace_packages', {}],
      ['get_frameworks', {}],
      ['get_architecture', {}],
      ['get_architecture', { file: 'src/features/checkout/checkout.ts' }],
      ['get_rules', {}],
      ['get_violations', {}],
      ['search_symbols', { query: 'Payment' }],
      ...(firstSymbolId ? [['get_symbol', { id: firstSymbolId }]] : []),
      [
        'get_context_pack',
        {
          query: 'checkout payment',
          targetFiles: ['src/features/checkout/checkout.ts'],
        },
      ],
      ['get_module_context', { file: 'src/features/checkout/checkout.ts' }],
      [
        'get_dependencies',
        { file: 'src/features/checkout/checkout.ts', depth: 2 },
      ],
      ['get_dependents', { file: 'src/shared/money.ts', depth: 2 }],
      ['analyze_impact', { file: 'src/shared/money.ts', depth: 2 }],
      [
        'get_dependency_path',
        {
          from: 'src/features/checkout/checkout.ts',
          to: 'src/shared/money.ts',
          depth: 5,
        },
      ],
      ['get_baseline_status', {}],
      [
        'suggest_file_location',
        {
          packagePath: '.',
          module: 'payments',
          entityType: 'service',
          proposedName: 'invoice-service',
        },
      ],
      [
        'get_similar_modules',
        { sourceFile: 'src/features/checkout/checkout.ts' },
      ],
      ['validate_changes', { mode: 'changed', useBaseline: true }],
      ['get_index_status', {}],
      ['get_cache_status', {}],
      ['refresh_project', {}],
    ];

    const responses = [];
    for (const [toolName, baseArgs] of calls) {
      if (!registeredNames.has(toolName)) continue;
      const args = withDetail(toolName, baseArgs);
      const result = await client.callTool({ name: toolName, arguments: args });
      const textContent = (result.content ?? [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('');
      const structuredJson =
        result.structuredContent !== undefined
          ? JSON.stringify(result.structuredContent)
          : '';
      const structuredBytes = Buffer.byteLength(structuredJson, 'utf8');
      const textContentBytes = Buffer.byteLength(textContent, 'utf8');
      const wireResultBytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
      const modelContextChars = textContent.length || structuredJson.length;
      responses.push({
        tool: toolName,
        detail: detail ?? 'default',
        inputBytes: Buffer.byteLength(JSON.stringify(args), 'utf8'),
        structuredBytes,
        textContentBytes,
        wireResultBytes,
        singleRepresentationChars: modelContextChars,
        estimatedContextTokensHeuristic:
          estimateTokensHeuristic(modelContextChars),
        truncated: detectTruncated(result.structuredContent),
        isError: Boolean(result.isError),
      });
    }

    const totalResponseContextTokens = responses.reduce(
      (sum, row) => sum + row.estimatedContextTokensHeuristic,
      0,
    );
    const totalStructuredBytes = responses.reduce(
      (sum, row) => sum + row.structuredBytes,
      0,
    );
    const totalTextBytes = responses.reduce(
      (sum, row) => sum + row.textContentBytes,
      0,
    );
    const totalWireBytes = responses.reduce(
      (sum, row) => sum + row.wireResultBytes,
      0,
    );
    const maxStructuredBytes = Math.max(
      ...responses.map((row) => row.structuredBytes),
    );
    const meanStructuredBytes = Math.round(
      totalStructuredBytes / Math.max(1, responses.length),
    );

    return {
      methodology: {
        description:
          'Synthetic 15-file TypeScript fixture with git history, baseline, violation, and working-tree diff. Distinguishes wire bytes (structuredContent + text content) from single-representation estimated context tokens (chars/4 heuristic).',
        detail: detail ?? 'default',
        toolProfile: toolProfile ?? 'all',
        node: process.version,
        platform: process.platform,
      },
      toolDefinitions: {
        toolCount: listed.tools.length,
        totalDefinitionBytes: Buffer.byteLength(toolsJson, 'utf8'),
        estimatedTokensHeuristic: estimateTokensHeuristic(toolsJson.length),
        largestSchemas: perToolDefs.slice(0, 5),
        tools: perToolDefs,
      },
      toolResponses: {
        callCount: responses.length,
        totalStructuredBytes,
        totalTextBytes,
        totalWireBytes,
        meanStructuredBytes,
        maxStructuredBytes,
        totalEstimatedContextTokensHeuristic: totalResponseContextTokens,
        meanEstimatedContextTokensHeuristic: Math.round(
          totalResponseContextTokens / Math.max(1, responses.length),
        ),
        responses,
      },
    };
  } finally {
    await client.close();
    rmSync(workspace, { recursive: true, force: true });
  }
}

function summarizeDelta(current, baseline) {
  if (!baseline) return undefined;
  const pct = (cur, base) =>
    base === 0 ? 0 : Number((((cur - base) / base) * 100).toFixed(1));
  return {
    definitionBytesDelta:
      current.toolDefinitions.totalDefinitionBytes -
      baseline.toolDefinitions.totalDefinitionBytes,
    definitionBytesPct: pct(
      current.toolDefinitions.totalDefinitionBytes,
      baseline.toolDefinitions.totalDefinitionBytes,
    ),
    structuredBytesDelta:
      current.toolResponses.totalStructuredBytes -
      baseline.toolResponses.totalStructuredBytes,
    structuredBytesPct: pct(
      current.toolResponses.totalStructuredBytes,
      baseline.toolResponses.totalStructuredBytes,
    ),
    estimatedContextTokensDelta:
      current.toolResponses.totalEstimatedContextTokensHeuristic -
      baseline.toolResponses.totalEstimatedContextTokensHeuristic,
    estimatedContextTokensPct: pct(
      current.toolResponses.totalEstimatedContextTokensHeuristic,
      baseline.toolResponses.totalEstimatedContextTokensHeuristic,
    ),
  };
}

async function main() {
  const { detail, toolProfile, matrix, out, baseline } = parseArgs(
    process.argv.slice(2),
  );
  const defaultBaselinePath = path.join(dir, 'baseline-before-win32.json');
  const baselinePath = baseline
    ? path.resolve(baseline)
    : existsSync(defaultBaselinePath)
      ? defaultBaselinePath
      : undefined;
  const baselineData = baselinePath
    ? JSON.parse(readFileSync(baselinePath, 'utf8').replace(/^\uFEFF/, ''))
    : undefined;

  let output;
  if (matrix) {
    const configs = [
      ['standard-all', 'standard', 'all'],
      ['compact-all', 'compact', 'all'],
      ['detailed-all', 'detailed', 'all'],
      ['standard-core', 'standard', 'core'],
      ['compact-core', 'compact', 'core'],
    ];
    const results = {};
    for (const [name, d, p] of configs) {
      const report = await runSingle(d, p);
      results[name] = {
        toolCount: report.toolDefinitions.toolCount,
        totalDefinitionBytes: report.toolDefinitions.totalDefinitionBytes,
        definitionTokensHeuristic:
          report.toolDefinitions.estimatedTokensHeuristic,
        callCount: report.toolResponses.callCount,
        totalStructuredBytes: report.toolResponses.totalStructuredBytes,
        totalWireBytes: report.toolResponses.totalWireBytes,
        meanStructuredBytes: report.toolResponses.meanStructuredBytes,
        maxStructuredBytes: report.toolResponses.maxStructuredBytes,
        totalEstimatedContextTokensHeuristic:
          report.toolResponses.totalEstimatedContextTokensHeuristic,
        meanEstimatedContextTokensHeuristic:
          report.toolResponses.meanEstimatedContextTokensHeuristic,
        ...(baselineData
          ? { deltaVsBaseline: summarizeDelta(report, baselineData) }
          : {}),
      };
    }
    output = {
      methodology:
        'Matrix across MCP detail levels and tool profiles vs pre-Phase-5 baseline (chars/4 heuristic; not an exact model tokenizer).',
      baselineFile: baselinePath ? path.basename(baselinePath) : null,
      baselineSummary: baselineData
        ? {
            toolCount: baselineData.toolDefinitions.toolCount,
            totalDefinitionBytes:
              baselineData.toolDefinitions.totalDefinitionBytes,
            definitionTokensHeuristic:
              baselineData.toolDefinitions.estimatedTokensHeuristic,
            callCount: baselineData.toolResponses.callCount,
            totalStructuredBytes:
              baselineData.toolResponses.totalStructuredBytes,
            totalWireBytes: baselineData.toolResponses.totalWireBytes,
            meanStructuredBytes: baselineData.toolResponses.meanStructuredBytes,
            maxStructuredBytes: baselineData.toolResponses.maxStructuredBytes,
            totalEstimatedContextTokensHeuristic:
              baselineData.toolResponses.totalEstimatedContextTokensHeuristic,
          }
        : null,
      modes: results,
    };
  } else {
    output = await runSingle(detail, toolProfile);
  }

  const json = `${JSON.stringify(output, null, 2)}\n`;
  if (out) {
    writeFileSync(path.resolve(out), json, 'utf8');
  }
  process.stdout.write(json);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
