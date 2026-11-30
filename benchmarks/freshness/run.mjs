import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { AnalysisSession, checkWorkspace } from '@archweave/core';

// All fixture data is synthetic and lives in a temporary directory. The warm
// measurements are point-in-time session checks, not a persistent-cache test.
async function main() {
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'archweave-freshness-bench-'),
  );
  async function put(file, data) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  async function timed(operation) {
    const start = performance.now();
    const value = await operation();
    return { ms: performance.now() - start, value };
  }
  try {
    await put('package.json', '{"name":"freshness-fixture","private":true}');
    await put(
      'tsconfig.json',
      '{"compilerOptions":{"moduleResolution":"node"}}',
    );
    for (let i = 0; i < 50; i++) {
      await put(`src/module${i}.ts`, `export const value${i} = ${i};\n`);
    }
    for (let i = 0; i < 400; i++) {
      await put(
        `node_modules/unrelated${i}/nested/package.json`,
        '{"name":"unrelated"}',
      );
      await put(`.next/generated${i}.js`, 'module.exports = 1;');
      await put(`.nuxt/generated${i}.js`, 'module.exports = 1;');
    }
    await put('assets/large.bin', Buffer.alloc(8 * 1024 * 1024, 1));
    const session = new AnalysisSession(root);
    const cold = await timed(() => session.getSnapshot());
    const warm = [];
    for (let i = 0; i < 5; i++)
      warm.push(await timed(() => session.getSnapshot()));
    await put('assets/large.bin', Buffer.alloc(8 * 1024 * 1024, 2));
    const asset = await timed(() => session.getSnapshot());
    await put('src/module0.ts', 'export const value0 = 100;\n');
    const source = await timed(() => session.getSnapshot());
    const full = await timed(() => checkWorkspace(root));
    const result = {
      methodology: {
        description:
          'One synthetic temporary workspace; one cold session, five unchanged queries, one asset edit, one source edit, and a separate full analysis. Timings include verification and report cloning; no persistent cache or incremental implementation is assumed.',
        sourceFiles: 50,
        unrelatedDependencyPackages: 400,
        generatedFilesPerFramework: 400,
        unrelatedAssetBytes: 8 * 1024 * 1024,
      },
      environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        cpu: os.cpus()[0]?.model ?? 'unknown',
      },
      timingsMs: {
        cold: cold.ms,
        unchangedQueries: warm.map((sample) => sample.ms),
        unrelatedAssetEdit: asset.ms,
        sourceEdit: source.ms,
        fullAnalysis: full.ms,
      },
      freshness: {
        cold: cold.value.freshness,
        unchangedQueries: warm.map((sample) => sample.value.freshness),
        unrelatedAssetEdit: asset.value.freshness,
        sourceEdit: source.value.freshness,
      },
      fullReportEquivalent:
        JSON.stringify(source.value.report) === JSON.stringify(full.value),
      memoryBytes: process.memoryUsage(),
    };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
