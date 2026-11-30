import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  AnalysisSession,
  checkWorkspace,
  TimingCollector,
} from '@archweave/core';

// Fixture generation is outside the measured interval. No fixture code runs.
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const match = /^--(sizes|runs)=(.+)$/.exec(arg);
    if (!match) throw new Error(`Unknown argument: ${arg}`);
    return [match[1], match[2]];
  }),
);
const sizes = (args.sizes ?? '120').split(',').map(Number);
const runs = Number(args.runs ?? 3);
if (
  !sizes.length ||
  sizes.some((n) => !Number.isInteger(n) || n < 16 || n > 10000) ||
  !Number.isInteger(runs) ||
  runs < 1 ||
  runs > 100
) {
  throw new Error('Use --sizes=<16..10000,...> and --runs=<1..100>');
}
const timed = async (action) => {
  const start = performance.now();
  const value = await action();
  return { ms: performance.now() - start, value };
};
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
};
const distribution = (values) => ({
  median: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  samples: values,
});
const memory = () => {
  if (global.gc) global.gc();
  return process.memoryUsage();
};
const execution = (value) => {
  const result = { ...value.execution };
  delete result.analysisGeneration;
  return result;
};

async function benchmark(size) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'archweave-incremental-'));
  const put = async (file, contents) => {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  };
  const config = (strict) =>
    JSON.stringify({
      compilerOptions: {
        moduleResolution: 'node',
        baseUrl: '.',
        paths: { '@shared': ['packages/p0/src/module0.ts'] },
        strict,
      },
    });
  try {
    await put(
      'package.json',
      JSON.stringify({
        name: 'benchmark',
        private: true,
        workspaces: ['packages/*'],
      }),
    );
    await put('tsconfig.json', config(false));
    await put(
      'node_modules/external-types/package.json',
      '{"name":"external-types","types":"index.d.ts"}',
    );
    await put(
      'node_modules/external-types/index.d.ts',
      'export interface External { value: number }\n',
    );
    // Eight independent chains share the first package's root via a path alias.
    // Each branch is also a workspace package. The imported declaration is tracked.
    const counts = Array.from(
      { length: 8 },
      (_, branch) => Math.floor(size / 8) + (branch < size % 8 ? 1 : 0),
    );
    for (let branch = 0; branch < counts.length; branch++) {
      await put(
        `packages/p${branch}/package.json`,
        JSON.stringify({ name: `benchmark-p${branch}`, version: '1.0.0' }),
      );
      for (let index = 0; index < counts[branch]; index++) {
        let contents;
        if (branch === 0 && index === 0) {
          contents =
            "import type { External } from 'external-types';\nexport const shared: External = { value: 1 };\nexport const value0 = shared.value;\n";
        } else if (index === 0) {
          contents =
            "import { shared } from '@shared';\nexport const value0 = shared.value;\n";
        } else {
          contents = `import { value${index - 1} } from './module${index - 1}';\nexport const value${index} = value${index - 1} + 1;\n`;
        }
        await put(`packages/p${branch}/src/module${index}.ts`, contents);
      }
    }
    const leaf = `packages/p7/src/module${counts[7] - 1}.ts`;
    const leafText = (number) =>
      `import { value${counts[7] - 2} } from './module${counts[7] - 2}';\nexport const value${counts[7] - 1} = value${counts[7] - 2} + ${number};\n`;
    const timings = new TimingCollector();
    const measure = async (action) => {
      timings.reset();
      const result = await timed(action);
      return { ...result, stagesMs: timings.snapshot() };
    };
    const session = new AnalysisSession(root, { timings });
    const initial = await measure(() => session.getSnapshot());
    const measurements = [];
    const memorySamples = [memory()];
    for (let run = 0; run < runs; run++) {
      const unchanged = await measure(() => session.getSnapshot());
      const overview = await measure(() => session.getOverview());
      // refresh() without a change intentionally chooses a full parse. It retains
      // the same before/after verification and consumer clone as the edit path.
      const forcedFull = await measure(() => session.refresh());
      await put(leaf, leafText(run + 2));
      const incremental = await measure(() => session.getSnapshot());
      const standalone = await measure(() => checkWorkspace(root, { timings }));
      const equivalent =
        JSON.stringify(incremental.value.report) ===
        JSON.stringify(standalone.value);
      await put('tsconfig.json', config(run % 2 === 0));
      const fallback = await measure(() => session.getSnapshot());
      const fallbackFull = await checkWorkspace(root);
      const fallbackEquivalent =
        JSON.stringify(fallback.value.report) === JSON.stringify(fallbackFull);
      if (
        unchanged.value.freshness !== 'fresh' ||
        overview.value.freshness !== 'fresh' ||
        overview.value.files !== unchanged.value.report.analysis.files.length ||
        forcedFull.value.freshness !== 'freshly-analyzed' ||
        incremental.value.freshness !== 'freshly-analyzed' ||
        fallback.value.freshness !== 'freshly-analyzed' ||
        forcedFull.value.execution.analysisMode !== 'full' ||
        incremental.value.execution.analysisMode !== 'incremental' ||
        fallback.value.execution.analysisMode !== 'full' ||
        !equivalent ||
        !fallbackEquivalent
      ) {
        throw new Error(
          `Verification, analysis mode, or independent equivalence failed at size ${size}, run ${run + 1}`,
        );
      }
      // This is serialization alone for a representative small overview shape;
      // it does not include MCP transport, redaction, or server handling.
      const report = unchanged.value.report;
      const representativeOverview = {
        schemaVersion: 1,
        analysis: {
          freshness: unchanged.value.freshness,
          analyzedAt: unchanged.value.analyzedAt,
          complete: unchanged.value.complete,
          execution: unchanged.value.execution,
        },
        root: report.analysis.root,
        files: report.analysis.files.length,
        symbols: report.analysis.symbols.length,
        dependencies: report.analysis.edges.length,
        packages: report.analysis.workspace.packages.length,
        violations: report.check.summary,
        diagnostics: report.analysis.diagnostics.length,
      };
      const serialized = await timed(() =>
        JSON.stringify(representativeOverview),
      );
      measurements.push({
        timingsMs: {
          unchanged: unchanged.ms,
          unchangedOverview: overview.ms,
          forcedFull: forcedFull.ms,
          incremental: incremental.ms,
          standalone: standalone.ms,
          fallback: fallback.ms,
          representativeMcpSerialization: serialized.ms,
        },
        stagesMs: {
          unchanged: unchanged.stagesMs,
          unchangedOverview: overview.stagesMs,
          forcedFull: forcedFull.stagesMs,
          incremental: incremental.stagesMs,
          standalone: standalone.stagesMs,
          fallback: fallback.stagesMs,
        },
        execution: {
          unchanged: execution(unchanged.value),
          unchangedOverview: execution(overview.value),
          forcedFull: execution(forcedFull.value),
          incremental: execution(incremental.value),
          fallback: execution(fallback.value),
        },
        equivalentToIndependentFull: equivalent,
        fallbackEquivalentToIndependentFull: fallbackEquivalent,
      });
      memorySamples.push(memory());
    }
    return {
      sourceFiles: size,
      initialSessionMs: initial.ms,
      initialStagesMs: initial.stagesMs,
      timingsMs: Object.fromEntries(
        Object.keys(measurements[0].timingsMs).map((key) => [
          key,
          distribution(measurements.map((m) => m.timingsMs[key])),
        ]),
      ),
      runs: measurements,
      memoryBytes: memorySamples,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const results = [];
for (const size of sizes) results.push(await benchmark(size));
process.stdout.write(
  `${JSON.stringify(
    {
      methodology: {
        description:
          'Synthetic workspace; each sample performs verified unchanged query, forced full session refresh, leaf edit incremental refresh, independent standalone analysis, and configuration-change fallback. Forced full and incremental include verification and consumer cloning; standalone does not. Every changed report is compared to independent analysis.',
        sizes,
        runs,
        percentile: 'nearest rank',
        memory: `process.memoryUsage after initial generation and each completed cycle; ${global.gc ? 'explicit GC requested' : 'GC not forced'}; process-wide, not per-session retained size`,
        fixture:
          'Eight workspace packages with dependency chains, a shared path alias, and an external declaration input.',
        stages:
          'Actual wall-clock timings from TimingCollector; stages may overlap and must not be summed. The representative MCP serialization is JSON.stringify of a small overview-shaped object only, excluding redaction and transport.',
      },
      environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        cpu: os.cpus()[0]?.model ?? 'unknown',
      },
      results,
    },
    null,
    2,
  )}\n`,
);
