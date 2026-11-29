import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildContext, checkWorkspace } from '@archweave/core';
import { percentile, scoreConstraints, scoreRetrieval } from './metrics.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(directory, 'fixture');
const repository = path.resolve(directory, '../..');

function options(args) {
  const result = { k: 5, iterations: 3 };
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (
      (option !== '--k' && option !== '--iterations') ||
      !/^\d+$/.test(args[index + 1] ?? '')
    )
      throw new Error(
        'Usage: node benchmarks/context-retrieval/run.mjs [--k 1..50] [--iterations 1..100]',
      );
    const value = Number(args[++index]);
    if (
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > (option === '--k' ? 50 : 100)
    )
      throw new Error(`Invalid ${option}`);
    result[option === '--k' ? 'k' : 'iterations'] = value;
  }
  return result;
}

async function main() {
  const { k, iterations } = options(process.argv.slice(2));
  const tasks = JSON.parse(
    await readFile(path.join(directory, 'tasks.json'), 'utf8'),
  );
  const manifest = JSON.parse(
    await readFile(path.join(repository, 'package.json'), 'utf8'),
  );
  const start = performance.now();
  const report = await checkWorkspace(root);
  const analysisMs = performance.now() - start;
  if (
    report.analysis.diagnostics.some((item) => item.category === 'incomplete')
  )
    throw new Error('Fixture analysis was incomplete');
  const discovered = new Set(report.analysis.files);
  if (!Array.isArray(tasks) || !tasks.length)
    throw new Error('No benchmark tasks');
  for (const task of tasks) {
    if (
      !task.id ||
      !task.query ||
      !Array.isArray(task.expectedFiles) ||
      !task.expectedFiles.length ||
      !Array.isArray(task.expectedConstraints)
    )
      throw new Error('Malformed benchmark task');
    for (const file of [...task.expectedFiles, ...(task.targetFiles ?? [])])
      if (!discovered.has(file))
        throw new Error(`Task ${task.id} refers to undiscovered file ${file}`);
  }
  // One unmeasured warmup per task; all measurements reuse the same analysis report.
  const request = (task) => ({
    root,
    query: task.query,
    targetFiles: task.targetFiles,
    maxFiles: k,
    maxTokens: 32000,
    includeTests: true,
    includeImpact: true,
  });
  for (const task of tasks) buildContext(report, request(task));
  const rows = [];
  const samples = [];
  for (const task of tasks) {
    let context;
    const times = [];
    for (let index = 0; index < iterations; index++) {
      const started = performance.now();
      context = buildContext(report, request(task));
      times.push(performance.now() - started);
    }
    samples.push(...times);
    const files = context.files.map((item) => item.file);
    rows.push({
      id: task.id,
      ...scoreRetrieval(files, task.expectedFiles, k),
      constraintCoverage: scoreConstraints(
        context.boundaryConstraints,
        task.expectedConstraints,
      ),
      returnedFiles: files,
      resultBytes: Buffer.byteLength(JSON.stringify(context), 'utf8'),
      truncated: context.truncated,
      retrievalMs: {
        p50: percentile(times, 0.5),
        p95: percentile(times, 0.95),
      },
    });
  }
  const mean = (values) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const constrained = rows.filter((row) => row.constraintCoverage.expected > 0);
  const result = {
    methodology: {
      description:
        'Synthetic curated fixture, warm context retrieval on a single cached workspace analysis; precision denominator is K.',
      k,
      iterations,
      tasks: tasks.length,
      sourceFiles: discovered.size,
      analysisRuns: 1,
      warmupsPerTask: 1,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      archweaveVersion: manifest.version,
    },
    analysisMs,
    summary: {
      meanPrecisionAtK: mean(rows.map((row) => row.precisionAtK)),
      meanRecallAtK: mean(rows.map((row) => row.recallAtK)),
      taskCoverage: rows.filter((row) => row.covered).length / rows.length,
      constraintRecall: constrained.length
        ? constrained.reduce(
            (sum, row) => sum + row.constraintCoverage.matched,
            0,
          ) /
          constrained.reduce(
            (sum, row) => sum + row.constraintCoverage.expected,
            0,
          )
        : null,
      meanResultBytes: mean(rows.map((row) => row.resultBytes)),
      retrievalMs: {
        p50: percentile(samples, 0.5),
        p95: percentile(samples, 0.95),
        samples: samples.length,
      },
    },
    tasks: rows,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
