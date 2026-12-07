import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildContext, checkWorkspace } from '@archweave/core';
import {
  measureContextPayload,
  percentile,
  scoreConstraints,
  scoreRetrieval,
} from './metrics.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(directory, 'fixture');
const repository = path.resolve(directory, '../..');

function options(args) {
  const result = {
    k: 5,
    iterations: 3,
    tasksFile: 'tasks.json',
    profile: undefined,
    matrix: false,
    out: undefined,
  };
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === '--matrix') {
      result.matrix = true;
      continue;
    }
    const next = args[++index];
    if (!next) {
      throw new Error(`Missing value for ${option}`);
    }
    if (option === '--k' || option === '--iterations') {
      if (!/^\d+$/.test(next)) throw new Error(`Invalid ${option}`);
      const value = Number(next);
      if (
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > (option === '--k' ? 50 : 100)
      )
        throw new Error(`Invalid ${option}`);
      result[option === '--k' ? 'k' : 'iterations'] = value;
    } else if (option === '--tasks') {
      result.tasksFile = next;
    } else if (option === '--profile') {
      if (!['compact', 'standard', 'detailed'].includes(next)) {
        throw new Error(
          'Invalid --profile; expected compact|standard|detailed',
        );
      }
      result.profile = next;
    } else if (option === '--out') {
      result.out = next;
    } else {
      throw new Error(
        'Usage: node benchmarks/context-retrieval/run.mjs [--k 1..50] [--iterations 1..100] [--tasks <file>] [--profile compact|standard|detailed] [--matrix] [--out <file>]',
      );
    }
  }
  return result;
}

function evaluateMode(report, tasks, k, iterations, buildRequest) {
  for (const task of tasks) buildContext(report, buildRequest(task));
  const rows = [];
  const samples = [];
  for (const task of tasks) {
    let context;
    const times = [];
    for (let index = 0; index < iterations; index++) {
      const started = performance.now();
      context = buildContext(report, buildRequest(task));
      times.push(performance.now() - started);
    }
    samples.push(...times);
    const files = context.files.map((item) => item.file);
    const size = measureContextPayload(context);
    rows.push({
      id: task.id,
      taskKind: context.taskKind ?? task.taskKind ?? 'edit',
      ...scoreRetrieval(files, task.expectedFiles, k),
      constraintCoverage: scoreConstraints(
        context.boundaryConstraints,
        task.expectedConstraints,
      ),
      returnedFiles: files,
      resultBytes: size.bytes,
      resultChars: size.chars,
      estimatedTokensHeuristic: size.estimatedTokensHeuristic,
      reportedEstimatedTokens: context.estimatedTokens,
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
  return {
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
      truncationRate: rows.filter((row) => row.truncated).length / rows.length,
      meanResultBytes: mean(rows.map((row) => row.resultBytes)),
      meanResultChars: mean(rows.map((row) => row.resultChars)),
      meanEstimatedTokensHeuristic: mean(
        rows.map((row) => row.estimatedTokensHeuristic),
      ),
      retrievalMs: {
        p50: percentile(samples, 0.5),
        p95: percentile(samples, 0.95),
        samples: samples.length,
      },
    },
    tasks: rows,
  };
}

async function main() {
  const opts = options(process.argv.slice(2));
  const resolvedTasksPath = path.isAbsolute(opts.tasksFile)
    ? opts.tasksFile
    : path.join(directory, opts.tasksFile);
  const tasks = JSON.parse(await readFile(resolvedTasksPath, 'utf8'));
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

  const baseEnv = {
    methodology: {
      description:
        'Synthetic curated fixture, warm context retrieval on a single cached workspace analysis; precision denominator is K. Token counts use deterministic chars/4 heuristic.',
      k: opts.k,
      iterations: opts.iterations,
      tasks: tasks.length,
      tasksFile: path.basename(resolvedTasksPath),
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
  };

  let outputPayload;
  if (opts.matrix) {
    const modeDefinitions = [
      {
        name: 'legacy-baseline-params',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          maxFiles: opts.k,
          maxTokens: 32000,
          includeTests: true,
          includeImpact: true,
        }),
      },
      {
        name: 'profile-compact',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          profile: 'compact',
        }),
      },
      {
        name: 'profile-standard',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          profile: 'standard',
        }),
      },
      {
        name: 'profile-detailed',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          profile: 'detailed',
        }),
      },
      {
        name: 'tests-off-impact-off',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          maxFiles: opts.k,
          maxTokens: 32000,
          includeTests: false,
          includeImpact: false,
        }),
      },
      {
        name: 'tests-on-impact-on',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          maxFiles: opts.k,
          maxTokens: 32000,
          includeTests: true,
          includeImpact: true,
        }),
      },
      {
        name: 'minimal-metadata',
        build: (task) => ({
          root,
          query: task.query,
          targetFiles: task.targetFiles,
          ...(task.taskKind ? { taskKind: task.taskKind } : {}),
          maxFiles: opts.k,
          maxTokens: 32000,
          includeTests: true,
          includeImpact: true,
          includeReasons: false,
          includeScores: false,
          includeEffectiveRules: false,
          includeLimitations: false,
        }),
      },
    ];
    const modes = {};
    for (const def of modeDefinitions) {
      modes[def.name] = evaluateMode(
        report,
        tasks,
        opts.k,
        opts.iterations,
        def.build,
      );
    }
    outputPayload = {
      ...baseEnv,
      modes: Object.fromEntries(
        Object.entries(modes).map(([name, data]) => [name, data.summary]),
      ),
      details: modes,
    };
  } else {
    const buildRequest = (task) =>
      opts.profile
        ? {
            root,
            query: task.query,
            targetFiles: task.targetFiles,
            ...(task.taskKind ? { taskKind: task.taskKind } : {}),
            profile: opts.profile,
          }
        : {
            root,
            query: task.query,
            targetFiles: task.targetFiles,
            ...(task.taskKind ? { taskKind: task.taskKind } : {}),
            maxFiles: opts.k,
            maxTokens: 32000,
            includeTests: true,
            includeImpact: true,
          };
    const evaluated = evaluateMode(
      report,
      tasks,
      opts.k,
      opts.iterations,
      buildRequest,
    );
    outputPayload = {
      ...baseEnv,
      summary: evaluated.summary,
      tasks: evaluated.tasks,
    };
  }

  const formatted = `${JSON.stringify(outputPayload, null, 2)}\n`;
  if (opts.out) {
    await writeFile(path.resolve(opts.out), formatted, 'utf8');
  }
  process.stdout.write(formatted);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
