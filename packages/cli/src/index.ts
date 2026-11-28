#!/usr/bin/env node
import path from 'node:path';
import { Command, CommanderError } from 'commander';
import {
  analyzeWorkspace,
  initializeProject,
  buildWorkspaceGraph,
  queryFileDependencies,
  searchSymbols,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '@archweave/language-adapters';
import { registerFrameworkDetectionAdapters } from '@archweave/framework-adapters';

const program = new Command();
program
  .name('archweave')
  .description('Local architecture analysis for JavaScript and TypeScript')
  .version('0.1.0')
  .exitOverride();
function registry() {
  const result = createDefaultAdapterRegistry();
  registerFrameworkDetectionAdapters(result);
  return result;
}
async function analyze(directory: string) {
  const result = await analyzeWorkspace(path.resolve(directory), registry());
  if (
    result.diagnostics.some(
      (diagnostic) => diagnostic.category === 'incomplete',
    )
  )
    process.exitCode = 2;
  return result;
}
function output(
  value: unknown,
  json: boolean | undefined,
  human: () => void,
): void {
  if (json) console.log(JSON.stringify(value, null, 2));
  else human();
}
program
  .command('init')
  .description('Create a data-only project configuration')
  .argument('[directory]', 'project directory', '.')
  .option('--json', 'output structured JSON')
  .action(async (directory: string, options: { json?: boolean }) => {
    const analysis = await analyze(directory);
    if (
      analysis.diagnostics.some(
        (diagnostic) => diagnostic.category === 'incomplete',
      )
    )
      throw new Error('Cannot initialize an incompletely analyzed project');
    const file = await initializeProject(directory);
    output(
      { config: file, workspace: analysis.workspace },
      options.json,
      () => {
        console.log(`Created ${file}`);
        for (const pkg of analysis.workspace.packages)
          console.log(
            `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
          );
      },
    );
  });
program
  .command('doctor')
  .description('Inspect configuration and project discovery')
  .argument('[directory]', 'project directory', '.')
  .option('--json', 'output structured JSON')
  .action(async (directory: string, options: { json?: boolean }) => {
    const result = await analyze(directory);
    const report = {
      root: result.root,
      files: result.files.length,
      workspace: result.workspace,
      diagnostics: result.diagnostics,
    };
    output(report, options.json, () => {
      console.log(
        `${report.root}: ${report.files} source files, ${report.diagnostics.length} diagnostics`,
      );
      for (const diagnostic of report.diagnostics)
        console.log(
          `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
        );
    });
  });
for (const name of ['scan', 'graph'] as const) {
  program
    .command(name)
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON')
    .action(async (directory: string, options: { json?: boolean }) => {
      const result = await analyze(directory);
      output(
        name === 'graph'
          ? { ...result, graph: buildWorkspaceGraph(result) }
          : result,
        options.json,
        () => {
          console.log(
            `${result.files.length} files, ${result.edges.length} dependencies, ${result.cycles.length} cycles, ${result.diagnostics.length} diagnostics`,
          );
          for (const pkg of result.workspace.packages)
            console.log(
              `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
            );
          for (const warning of result.workspace.warnings)
            console.error(`Workspace: ${warning}`);
          for (const diagnostic of result.diagnostics)
            console.error(
              `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
            );
          if (name === 'graph')
            for (const edge of result.edges)
              console.log(
                `${edge.from} -> ${edge.to ?? edge.specifier} (${edge.resolution}, ${edge.kind})`,
              );
        },
      );
    });
}
program
  .command('search')
  .description('Search discovered symbol names')
  .argument('<query>', 'symbol name or substring')
  .argument('[directory]', 'project directory', '.')
  .option('--json', 'output structured JSON')
  .action(
    async (query: string, directory: string, options: { json?: boolean }) => {
      const result = await analyze(directory);
      const symbols = searchSymbols(result.symbols, query);
      output({ query, symbols }, options.json, () => {
        for (const symbol of symbols)
          console.log(
            `${symbol.file}:${symbol.line}:${symbol.column} ${symbol.kind} ${symbol.name}`,
          );
      });
    },
  );
for (const name of ['dependencies', 'dependents', 'impact'] as const) {
  program
    .command(name)
    .description(
      name === 'impact'
        ? 'Show potentially affected files with static dependency paths'
        : `Show file ${name}`,
    )
    .argument('<file>', 'workspace-relative source file')
    .argument('[directory]', 'workspace directory', '.')
    .option('--json', 'output structured JSON')
    .option(
      '--depth <depth>',
      'maximum dependency distance',
      name === 'impact' ? '3' : '1',
    )
    .option('--runtime-only', 'follow runtime dependencies only')
    .action(
      async (
        file: string,
        directory: string,
        options: { json?: boolean; depth: string; runtimeOnly?: boolean },
      ) => {
        if (!/^\d+$/.test(options.depth))
          throw new Error('Depth must be an integer between 0 and 100');
        const result = await analyze(directory);
        const query = queryFileDependencies(
          buildWorkspaceGraph(result),
          result.root,
          file,
          name === 'dependencies' ? 'dependencies' : 'dependents',
          Number(options.depth),
          options.runtimeOnly ? 'runtime' : undefined,
        );
        output(
          {
            ...query,
            ...(name === 'impact'
              ? {
                  note: 'Potential static impact only; runtime coverage is not guaranteed.',
                }
              : {}),
          },
          options.json,
          () => {
            if (name === 'impact')
              console.log(
                'Potential static impact; runtime coverage is not guaranteed.',
              );
            for (const item of query.items)
              console.log(
                `${item.file}: ${item.path.nodes.map((node) => node.key).join(' -> ')}`,
              );
          },
        );
      },
    );
}
program.parseAsync().catch((error: unknown) => {
  if (error instanceof CommanderError) {
    process.exitCode = error.exitCode === 0 ? 0 : 2;
    return;
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
