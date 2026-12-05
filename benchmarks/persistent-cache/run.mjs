import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CORE_DIST_URL = pathToFileURL(
  path.resolve(REPO_ROOT, 'packages', 'core', 'dist', 'index.js'),
).href;
const ADAPTERS_DIST_URL = pathToFileURL(
  path.resolve(REPO_ROOT, 'packages', 'language-adapters', 'dist', 'index.js'),
).href;

function computeEquivalenceDigest(report) {
  const canonical = {
    files: [...report.analysis.files].sort(),
    candidateFiles: [...report.analysis.candidateFiles].sort(),
    packages: report.analysis.workspace.packages
      .map((pkg) => `${pkg.name ?? ''}:${pkg.root}`)
      .sort(),
    edges: report.analysis.edges
      .map(
        (e) =>
          `${e.from}|${e.specifier}|${e.to ?? ''}|${e.kind}|${e.resolution}`,
      )
      .sort(),
    symbols: report.analysis.symbols
      .map((s) => `${s.file}:${s.name}:${s.kind}`)
      .sort(),
    exports: report.analysis.exports
      .map((e) => `${e.file}:${e.name}:${e.kind}`)
      .sort(),
    diagnostics: report.analysis.diagnostics
      .map((d) => `${d.code}:${d.file ?? ''}:${d.message}`)
      .sort(),
    violations: report.check.violations
      .map((v) => `${v.ruleId}:${v.severity}:${v.file}:${v.line}:${v.message}`)
      .sort(),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

async function runWorker() {
  const mode = process.env.BENCH_MODE;
  const root = process.env.BENCH_ROOT;
  if (!mode || !root) {
    throw new Error('BENCH_MODE and BENCH_ROOT are required');
  }

  let tsFileExistsCalls = 0;
  const origFileExists = ts.sys.fileExists.bind(ts.sys);
  ts.sys.fileExists = (p) => {
    tsFileExistsCalls += 1;
    return origFileExists(p);
  };

  const core = await import(CORE_DIST_URL);
  const { createDefaultAdapterRegistry } = await import(ADAPTERS_DIST_URL);
  const adapters = createDefaultAdapterRegistry();
  const rules = core.createDefaultRuleRegistry(adapters);

  if (mode === 'oracle') {
    const start = process.hrtime.bigint();
    const report = await core.checkWorkspace(root, {
      adapterRegistry: adapters,
      ruleRegistry: rules,
    });
    const sessionMs = Number(process.hrtime.bigint() - start) / 1e6;
    if (typeof globalThis.gc === 'function') globalThis.gc();
    const mem = process.memoryUsage();
    console.log(
      JSON.stringify({
        sessionMs,
        equivalenceDigest: computeEquivalenceDigest(report),
        files: report.analysis.files.length,
        memory: {
          rssBytes: mem.rss,
          heapUsedBytes: mem.heapUsed,
          heapTotalBytes: mem.heapTotal,
          externalBytes: mem.external,
        },
      }),
    );
    return;
  }

  const persistentCache = mode !== 'cold-no-cache';
  const session = new core.AnalysisSession(
    root,
    {
      adapterRegistry: adapters,
      ruleRegistry: rules,
    },
    {
      registriesAreStable: true,
      persistentCache,
    },
  );

  const start = process.hrtime.bigint();
  const snapshot = await session.getSnapshot();
  const sessionMs = Number(process.hrtime.bigint() - start) / 1e6;
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const mem = process.memoryUsage();

  console.log(
    JSON.stringify({
      sessionMs,
      equivalenceDigest: computeEquivalenceDigest(snapshot.report),
      tsFileExistsCalls,
      files: snapshot.report.analysis.files.length,
      execution: snapshot.execution,
      persistentCache: snapshot.persistentCache,
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
      },
    }),
  );
}

function parseArgs(argv) {
  let sizes = [120, 1000];
  let runs = 3;
  for (const arg of argv) {
    if (arg.startsWith('--sizes=')) {
      sizes = arg
        .slice('--sizes='.length)
        .split(',')
        .map((value) => Number.parseInt(value.trim(), 10))
        .filter(
          (value) => Number.isFinite(value) && value >= 16 && value <= 10_000,
        );
    } else if (arg.startsWith('--runs=')) {
      const parsed = Number.parseInt(arg.slice('--runs='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) {
        runs = parsed;
      }
    }
  }
  return { sizes, runs };
}

function writeWorkspaceFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function createFixture(root, targetFileCount) {
  const packageCount = 8;
  const files = {
    'package.json': JSON.stringify(
      { name: 'bench-persistent-cache', version: '1.0.0', private: true },
      null,
      2,
    ),
    'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n',
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          baseUrl: '.',
          paths: {
            '@shared/*': ['packages/pkg-0/src/*'],
          },
        },
        include: ['packages/*/src/**/*'],
      },
      null,
      2,
    ),
    'archweave.config.json': JSON.stringify(
      {
        schemaVersion: 1,
        architecture: {
          preset: 'custom',
          modules: Object.fromEntries(
            Array.from({ length: packageCount }, (_, i) => [
              `pkg-${i}`,
              `packages/pkg-${i}/src/**`,
            ]),
          ),
          boundaries: [],
        },
        rules: {
          'no-unresolved-imports': 'error',
        },
      },
      null,
      2,
    ),
    'node_modules/external-types/package.json': JSON.stringify({
      name: 'external-types',
      version: '1.0.0',
      types: './index.d.ts',
    }),
    'node_modules/external-types/index.d.ts':
      'export interface ExternalRecord { id: string; }\n',
  };

  for (let p = 0; p < packageCount; p += 1) {
    files[`packages/pkg-${p}/package.json`] = JSON.stringify({
      name: `@bench/pkg-${p}`,
      version: '1.0.0',
      type: 'module',
    });
  }

  let created = 0;
  let step = 0;
  while (created < targetFileCount) {
    const pkgIdx = created % packageCount;
    const fileIdx = Math.floor(created / packageCount);
    const rel = `packages/pkg-${pkgIdx}/src/mod-${fileIdx}.ts`;
    const imports = [];
    if (fileIdx === 0 && pkgIdx === 0) {
      imports.push("import type { ExternalRecord } from 'external-types';");
      imports.push(
        `export function sharedBase_${step}(r: ExternalRecord): string { return r.id; }`,
      );
    } else if (fileIdx > 0) {
      imports.push(
        `import { fn_${pkgIdx}_${fileIdx - 1} } from './mod-${fileIdx - 1}.js';`,
      );
      if (pkgIdx > 0) {
        imports.push("import { sharedBase_0 } from '@shared/mod-0.js';");
        imports.push(
          `export function fn_${pkgIdx}_${fileIdx}(v: string): string { return fn_${pkgIdx}_${fileIdx - 1}(sharedBase_0({ id: v })); }`,
        );
      } else {
        imports.push(
          `export function fn_${pkgIdx}_${fileIdx}(v: string): string { return fn_${pkgIdx}_${fileIdx - 1}(v); }`,
        );
      }
    } else {
      imports.push("import { sharedBase_0 } from '@shared/mod-0.js';");
      imports.push(
        `export function fn_${pkgIdx}_0(v: string): string { return sharedBase_0({ id: v }); }`,
      );
    }
    files[rel] = `${imports.join('\n')}\n`;
    created += 1;
    step += 1;
  }

  writeWorkspaceFiles(root, files);
}

function measureSubprocess(root, mode) {
  const execArgs = ['--expose-gc', __filename, '--worker'];
  const start = process.hrtime.bigint();
  const res = spawnSync(process.execPath, execArgs, {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      BENCH_MODE: mode,
      BENCH_ROOT: root,
    },
  });
  const subprocessWallMs = Number(process.hrtime.bigint() - start) / 1e6;
  if (res.status !== 0) {
    throw new Error(
      `Benchmark child failed (mode=${mode}, exit=${res.status}):\nstdout=${res.stdout}\nstderr=${res.stderr}`,
    );
  }
  const parsed = JSON.parse(res.stdout);
  return {
    ...parsed,
    subprocessWallMs,
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

function directoryByteSize(dir) {
  let total = 0;
  const metaPath = path.join(dir, 'metadata.json');
  try {
    total += statSync(metaPath).size;
  } catch {
    // ignore missing
  }
  const genDir = path.join(dir, 'generations');
  try {
    for (const entry of ts.sys.readDirectory(genDir, ['.json'])) {
      total += statSync(entry).size;
    }
  } catch {
    // ignore missing
  }
  return total;
}

function summarizeScenario(samples) {
  const sessionLatencies = samples.map((s) => s.sessionMs);
  const subprocessLatencies = samples.map((s) => s.subprocessWallMs);
  const rssValues = samples.map((s) => s.memory.rssBytes);
  const heapValues = samples.map((s) => s.memory.heapUsedBytes);
  const last = samples[samples.length - 1];
  return {
    runs: samples.length,
    medianSessionMs: Number(median(sessionLatencies).toFixed(2)),
    p95SessionMs: Number(p95(sessionLatencies).toFixed(2)),
    medianSubprocessMs: Number(median(subprocessLatencies).toFixed(2)),
    p95SubprocessMs: Number(p95(subprocessLatencies).toFixed(2)),
    cacheStatus: last.persistentCache.status,
    cacheHit: last.persistentCache.hit,
    compatible: last.persistentCache.compatible,
    analysisMode: last.persistentCache.analysisMode,
    reusedRecords: last.persistentCache.reusedRecords,
    invalidatedRecords: last.persistentCache.invalidatedRecords,
    recomputedRecords: last.persistentCache.recomputedRecords,
    reusedInputCount: last.persistentCache.reusedInputCount,
    invalidatedInputCount: last.persistentCache.invalidatedInputCount,
    recomputedInputCount: last.persistentCache.recomputedInputCount,
    cacheSizeBytes: last.persistentCache.cacheSizeBytes,
    diskCacheSizeBytes: last.diskCacheSizeBytes,
    tsFileExistsCallsMedian: Math.round(
      median(samples.map((s) => s.tsFileExistsCalls)),
    ),
    medianRssBytes: Math.round(median(rssValues)),
    medianHeapUsedBytes: Math.round(median(heapValues)),
    equivalentToFullAnalysis: samples.every((s) => s.equivalent),
  };
}

async function runBenchmarkSuite() {
  const { sizes, runs } = parseArgs(process.argv.slice(2));
  const fixtureResults = [];

  for (const targetFiles of sizes) {
    const scenarios = {
      coldWithoutCache: [],
      warmValidCache: [],
      partialInvalidatedCache: [],
      incompatibleCacheFallback: [],
      corruptedCacheRecovery: [],
    };

    for (let run = 0; run < runs; run += 1) {
      const root = mkdtempSync(
        path.join(tmpdir(), `archweave-bench-pc-${targetFiles}-`),
      );
      try {
        createFixture(root, targetFiles);
        const baselineOracle = measureSubprocess(root, 'oracle');

        // 1. Cold process without cache
        const coldSample = measureSubprocess(root, 'cold-no-cache');
        if (coldSample.equivalenceDigest !== baselineOracle.equivalenceDigest) {
          throw new Error(`Cold equivalence mismatch on ${targetFiles} files`);
        }
        scenarios.coldWithoutCache.push({
          ...coldSample,
          diskCacheSizeBytes: 0,
          equivalent: true,
        });

        // Populate cache cleanly (separate warmup process)
        const populateSample = measureSubprocess(root, 'session');
        if (
          populateSample.persistentCache.status !== 'miss' ||
          populateSample.equivalenceDigest !== baselineOracle.equivalenceDigest
        ) {
          throw new Error(
            `Populate step failed (status=${populateSample.persistentCache.status})`,
          );
        }

        // 2. New process with valid persistent cache
        const warmSample = measureSubprocess(root, 'session');
        if (
          warmSample.persistentCache.status !== 'hit' ||
          warmSample.equivalenceDigest !== baselineOracle.equivalenceDigest
        ) {
          throw new Error(
            `Warm cache hit/equivalence failed (status=${warmSample.persistentCache.status})`,
          );
        }
        scenarios.warmValidCache.push({
          ...warmSample,
          diskCacheSizeBytes: directoryByteSize(
            path.join(root, '.archweave', 'cache'),
          ),
          equivalent: true,
        });

        // 3. New process with partially invalidated cache (edit 1 file, restore after)
        const targetRel = path.join('packages', 'pkg-1', 'src', 'mod-1.ts');
        const targetAbs = path.join(root, targetRel);
        const originalTargetContent = readFileSync(targetAbs, 'utf8');
        writeFileSync(
          targetAbs,
          `${originalTargetContent}export const benchModified_${run} = ${run};\n`,
          'utf8',
        );
        const modifiedOracle = measureSubprocess(root, 'oracle');
        const partialSample = measureSubprocess(root, 'session');
        if (
          partialSample.persistentCache.status !== 'partial-hit' ||
          partialSample.equivalenceDigest !== modifiedOracle.equivalenceDigest
        ) {
          throw new Error(
            `Partial invalidation failed (status=${partialSample.persistentCache.status})`,
          );
        }
        scenarios.partialInvalidatedCache.push({
          ...partialSample,
          diskCacheSizeBytes: directoryByteSize(
            path.join(root, '.archweave', 'cache'),
          ),
          equivalent: true,
        });

        // Restore original file and repopulate clean baseline cache before incompatible & corrupt tests
        writeFileSync(targetAbs, originalTargetContent, 'utf8');
        measureSubprocess(root, 'session');

        // 4. Incompatible-cache fallback (incompatible schemaVersion in metadata.json)
        const metaPath = path.join(
          root,
          '.archweave',
          'cache',
          'metadata.json',
        );
        const metaObj = JSON.parse(readFileSync(metaPath, 'utf8'));
        writeFileSync(
          metaPath,
          JSON.stringify({ ...metaObj, schemaVersion: 999 }),
          'utf8',
        );
        const incompatSample = measureSubprocess(root, 'session');
        if (
          incompatSample.persistentCache.status !== 'incompatible' ||
          incompatSample.equivalenceDigest !== baselineOracle.equivalenceDigest
        ) {
          throw new Error(
            `Incompatible fallback failed (status=${incompatSample.persistentCache.status})`,
          );
        }
        scenarios.incompatibleCacheFallback.push({
          ...incompatSample,
          diskCacheSizeBytes: directoryByteSize(
            path.join(root, '.archweave', 'cache'),
          ),
          equivalent: true,
        });

        // 5. Corrupted-cache recovery
        writeFileSync(metaPath, '{corrupted json', 'utf8');
        const corruptSample = measureSubprocess(root, 'session');
        if (
          corruptSample.persistentCache.status !== 'corrupted' ||
          corruptSample.equivalenceDigest !== baselineOracle.equivalenceDigest
        ) {
          throw new Error(
            `Corrupted recovery failed (status=${corruptSample.persistentCache.status})`,
          );
        }
        scenarios.corruptedCacheRecovery.push({
          ...corruptSample,
          diskCacheSizeBytes: directoryByteSize(
            path.join(root, '.archweave', 'cache'),
          ),
          equivalent: true,
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    fixtureResults.push({
      targetFiles,
      actualSourceFiles: targetFiles,
      scenarios: {
        coldWithoutCache: summarizeScenario(scenarios.coldWithoutCache),
        warmValidCache: summarizeScenario(scenarios.warmValidCache),
        partialInvalidatedCache: summarizeScenario(
          scenarios.partialInvalidatedCache,
        ),
        incompatibleCacheFallback: summarizeScenario(
          scenarios.incompatibleCacheFallback,
        ),
        corruptedCacheRecovery: summarizeScenario(
          scenarios.corruptedCacheRecovery,
        ),
      },
    });
  }

  const output = {
    schemaVersion: 1,
    benchmark: 'persistent-cache-cross-process',
    recordedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      typescriptVersion: ts.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: cpus()[0]?.model ?? 'unknown',
      cpuCount: cpus().length,
    },
    runsPerSize: runs,
    fixtures: fixtureResults,
  };
  console.log(JSON.stringify(output, null, 2));
}

if (process.argv.includes('--worker')) {
  await runWorker();
} else {
  await runBenchmarkSuite();
}
