#!/usr/bin/env node
import path from 'node:path';
import { Command } from 'commander';
import {
  analyzeProject,
  discoverWorkspace,
  type FrameworkPackage,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '@archweave/language-adapters';
import { registerFrameworkDetectionAdapters } from '@archweave/framework-adapters';

const program = new Command();
program
  .name('archweave')
  .description('Local architecture analysis for JavaScript and TypeScript')
  .version('0.1.0');
for (const name of ['scan', 'graph'] as const) {
  program
    .command(name)
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON')
    .action(async (directory: string, options: { json?: boolean }) => {
      const analysis = analyzeProject(path.resolve(directory));
      const workspace = await discoverWorkspace(analysis.root);
      const registry = createDefaultAdapterRegistry();
      registerFrameworkDetectionAdapters(registry);
      const packages = workspace.packages.length
        ? workspace.packages
        : [
            {
              path: analysis.root,
              relativePath: '.',
              manifest: {},
              internalDependencies: [],
            },
          ];
      const detectedPackages = packages.map((pkg) => {
        const prefix = pkg.relativePath === '.' ? '' : `${pkg.relativePath}/`;
        const ownedFiles = analysis.candidateFiles
          .filter(
            (file) =>
              file.startsWith(prefix) &&
              !packages.some(
                (other) =>
                  other.relativePath !== '.' &&
                  other.relativePath !== pkg.relativePath &&
                  file.startsWith(`${other.relativePath}/`) &&
                  (prefix === '' || other.relativePath.startsWith(prefix)),
              ),
          )
          .map((file) => file.slice(prefix.length));
        const manifest: {
          -readonly [K in keyof NonNullable<
            FrameworkPackage['manifest']
          >]: NonNullable<FrameworkPackage['manifest']>[K];
        } = {};
        for (const section of [
          'dependencies',
          'devDependencies',
          'peerDependencies',
          'optionalDependencies',
        ] as const) {
          const value = pkg.manifest[section];
          if (value && typeof value === 'object' && !Array.isArray(value))
            manifest[section] = Object.fromEntries(
              Object.entries(value).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === 'string',
              ),
            );
        }
        const detected = registry
          .select({ root: pkg.path, files: ownedFiles, manifest })
          .map(({ detection, files }) => ({ ...detection, files }));
        return {
          path: pkg.relativePath,
          name: 'name' in pkg ? pkg.name : undefined,
          dependencies: pkg.internalDependencies,
          adapters: detected,
        };
      });
      const result = {
        ...analysis,
        workspace: { packages: detectedPackages, warnings: workspace.warnings },
      };
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(
          `${result.files.length} files, ${result.edges.length} dependencies, ${result.cycles.length} cycles, ${result.diagnostics.length} diagnostics`,
        );
        for (const pkg of detectedPackages)
          console.log(
            `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
          );
        for (const warning of workspace.warnings)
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
      }
    });
}
program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
