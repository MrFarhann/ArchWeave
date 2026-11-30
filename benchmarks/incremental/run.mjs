import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { AnalysisSession, checkWorkspace } from '@archweave/core';

// Synthetic, isolated fixture. Timings include session verification and cloning.
async function main() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'archweave-incremental-'));
  const put = async (file, contents) => {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  };
  const timed = async (action) => {
    const start = performance.now();
    const value = await action();
    return { ms: performance.now() - start, value };
  };
  try {
    await put(
      'package.json',
      '{"name":"incremental-benchmark","private":true}',
    );
    await put(
      'tsconfig.json',
      '{"compilerOptions":{"moduleResolution":"node"}}',
    );
    // Four independent 30-file branches, each with a chain of imports.
    for (let branch = 0; branch < 4; branch++) {
      for (let index = 0; index < 30; index++) {
        const previous = index
          ? `import { value${index - 1} } from './module${index - 1}';\n`
          : '';
        const expression = index ? `value${index - 1} + 1` : `${branch}`;
        await put(
          `src/branch${branch}/module${index}.ts`,
          `${previous}export const value${index} = ${expression};\n`,
        );
      }
    }
    const session = new AnalysisSession(root);
    const initial = await timed(() => session.getSnapshot());
    const unchanged = await timed(() => session.getSnapshot());
    await put(
      'src/branch0/module29.ts',
      "import { value28 } from './module28';\nexport const value29 = value28 + 2;\n",
    );
    const incremental = await timed(() => session.getSnapshot());
    const full = await timed(() => checkWorkspace(root));
    await put(
      'tsconfig.json',
      '{"compilerOptions":{"moduleResolution":"node","strict":true}}',
    );
    const fallback = await timed(() => session.getSnapshot());
    const fallbackFull = await checkWorkspace(root);
    const equivalent =
      JSON.stringify(incremental.value.report) === JSON.stringify(full.value);
    const fallbackEquivalent =
      JSON.stringify(fallback.value.report) === JSON.stringify(fallbackFull);
    const result = {
      methodology: {
        description:
          'One run on a synthetic temporary workspace with four dependency branches. Times include session verification and report cloning; the separate full analysis uses checkWorkspace directly. No speedup is inferred from one run.',
        sourceFiles: 120,
        stages: [
          'initial session analysis',
          'unchanged verified query',
          'existing source edit',
          'independent full analysis',
          'configuration edit with full fallback',
        ],
      },
      environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        cpu: os.cpus()[0]?.model ?? 'unknown',
      },
      timingsMs: {
        initial: initial.ms,
        unchanged: unchanged.ms,
        incremental: incremental.ms,
        independentFull: full.ms,
        fallback: fallback.ms,
      },
      execution: {
        initial: initial.value.execution,
        unchanged: unchanged.value.execution,
        incremental: incremental.value.execution,
        fallback: fallback.value.execution,
      },
      equivalentToIndependentFull: equivalent,
      fallbackEquivalentToIndependentFull: fallbackEquivalent,
      memoryBytes: process.memoryUsage(),
    };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (
      !equivalent ||
      !fallbackEquivalent ||
      incremental.value.execution?.analysisMode !== 'incremental' ||
      fallback.value.execution?.analysisMode !== 'full'
    )
      process.exitCode = 1;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
