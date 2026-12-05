#!/usr/bin/env node
import path from 'node:path';
import readline from 'node:readline/promises';
import { Command, CommanderError } from 'commander';
import {
  ARCHITECTURE_PRESETS,
  AnalysisSession,
  applyAgentSync,
  buildContext,
  planAgentSync,
  checkWorkspace,
  clearAnalysisCache,
  computeConfigDigest,
  createBaseline,
  createDefaultRuleRegistry,
  DEFAULT_BASELINE_FILE,
  initializeProject,
  inspectArchitectureCandidates,
  inspectPersistentCacheStatus,
  queryFileDependencies,
  readBaseline,
  readProjectConfig,
  searchSymbols,
  suggestFileLocations,
  writeBaseline,
  validateModifiedWorkspace,
  type AnalysisSessionSnapshot,
  type ArchitecturePreset,
  type CheckWorkspaceOptions,
  type PersistentCacheReport,
  type ProjectConfig,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '@archweave/language-adapters';
import { registerFrameworkDetectionAdapters } from '@archweave/framework-adapters';

const program = new Command();
program
  .name('archweave')
  .description('Local architecture analysis for JavaScript and TypeScript')
  .version('0.1.0')
  .exitOverride();

function adapterRegistry() {
  const result = createDefaultAdapterRegistry();
  registerFrameworkDetectionAdapters(result);
  return result;
}

function ruleRegistry(adapters = adapterRegistry()) {
  return createDefaultRuleRegistry(adapters);
}

function parsePresetOption(
  preset: string | undefined,
): ArchitecturePreset | undefined {
  if (preset === undefined) return undefined;
  if (!ARCHITECTURE_PRESETS.includes(preset as ArchitecturePreset)) {
    throw new Error(
      `Invalid architecture preset "${preset}". Expected one of: ${ARCHITECTURE_PRESETS.join(', ')}`,
    );
  }
  return preset as ArchitecturePreset;
}

async function runSession(
  directory: string,
  options: Omit<CheckWorkspaceOptions, 'adapterRegistry' | 'ruleRegistry'> & {
    forceFullRebuild?: boolean;
    persistentCache?: boolean;
  } = {},
): Promise<AnalysisSessionSnapshot> {
  const adapters = adapterRegistry();
  const rules = ruleRegistry(adapters);
  const { forceFullRebuild, persistentCache, ...checkOptions } = options;
  const session = new AnalysisSession(
    path.resolve(directory),
    {
      ...checkOptions,
      adapterRegistry: adapters,
      ruleRegistry: rules,
    },
    {
      registriesAreStable: true,
      ...(persistentCache !== undefined ? { persistentCache } : {}),
    },
  );
  const snapshot = forceFullRebuild
    ? await session.refresh({ forceFullRebuild: true })
    : await session.getSnapshot();
  if (
    snapshot.report.analysis.diagnostics.some(
      (diagnostic) => diagnostic.category === 'incomplete',
    )
  ) {
    process.exitCode = 2;
  }
  return snapshot;
}

function formatCacheSummary(cache: PersistentCacheReport): string {
  return `Cache: ${cache.hit ? 'hit' : 'miss'} (${cache.status}, compatible=${cache.compatible}, size=${cache.cacheSizeBytes}B, mode=${cache.analysisMode}, reused=${cache.reusedInputCount}, invalidated=${cache.invalidatedInputCount}, recomputed=${cache.recomputedInputCount})`;
}

async function analyze(
  directory: string,
  configFile?: string,
  persistentCache = true,
) {
  return runSession(directory, {
    ...(configFile ? { configFile } : {}),
    persistentCache,
  });
}

function output(
  value: unknown,
  json: boolean | undefined,
  human: () => void,
): void {
  if (json) console.log(JSON.stringify(value, null, 2));
  else human();
}

async function promptPresetInteractively(
  observations: ReturnType<typeof inspectArchitectureCandidates>,
): Promise<ArchitecturePreset | undefined> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    console.error(
      'Select an architecture preset (leave blank for data-only config):',
    );
    if (observations.length > 0) {
      console.error(
        `Observed candidates (not enforced): ${observations
          .map((item) => `${item.preset} (${item.confidence})`)
          .join(', ')}`,
      );
    }
    console.error(`Available presets: ${ARCHITECTURE_PRESETS.join(', ')}`);
    const answer = (await rl.question('Preset [none]: ')).trim();
    if (!answer || answer === 'none') return undefined;
    return parsePresetOption(answer);
  } finally {
    rl.close();
  }
}

program
  .command('init')
  .description('Create a data-only project configuration')
  .argument('[directory]', 'project directory', '.')
  .option('--json', 'output structured JSON')
  .option('--preset <preset>', 'architecture preset to configure')
  .option('-y, --yes', 'initialize non-interactively using flags/defaults')
  .option('--non-interactive', 'alias for --yes')
  .action(
    async (
      directory: string,
      options: {
        json?: boolean;
        preset?: string;
        yes?: boolean;
        nonInteractive?: boolean;
      },
    ) => {
      let preset = parsePresetOption(options.preset);
      const sessionSnapshot = await analyze(directory, undefined, false);
      const analysis = sessionSnapshot.report.analysis;
      if (
        analysis.diagnostics.some(
          (diagnostic) => diagnostic.category === 'incomplete',
        )
      ) {
        throw new Error('Cannot initialize an incompletely analyzed project');
      }
      const observations = inspectArchitectureCandidates(analysis);
      const nonInteractive =
        Boolean(options.yes) ||
        Boolean(options.nonInteractive) ||
        Boolean(options.json) ||
        Boolean(preset) ||
        !process.stdin.isTTY;
      if (!nonInteractive) {
        preset = await promptPresetInteractively(observations);
      }
      const file = await initializeProject(directory, {
        ...(preset ? { preset } : {}),
      });
      output(
        {
          config: file,
          ...(preset ? { preset } : {}),
          workspace: analysis.workspace,
          observations,
        },
        options.json,
        () => {
          console.log(`Created ${file}${preset ? ` (preset: ${preset})` : ''}`);
          for (const pkg of analysis.workspace.packages) {
            console.log(
              `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
            );
          }
        },
      );
    },
  );

program
  .command('doctor')
  .description(
    'Inspect configuration, baseline compatibility, and project discovery',
  )
  .argument('[directory]', 'project directory', '.')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--json', 'output structured JSON')
  .action(
    async (directory: string, options: { config?: string; json?: boolean }) => {
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const resolvedDir = path.resolve(directory);
      let config: ProjectConfig | undefined;
      let configError: string | undefined;
      try {
        config = await readProjectConfig(resolvedDir, {
          ...(options.config ? { configFile: options.config } : {}),
          ruleRegistry: rules,
        });
      } catch (error) {
        configError = error instanceof Error ? error.message : String(error);
        process.exitCode = 2;
      }

      if (configError) {
        const errorReport = {
          root: resolvedDir,
          configuration: {
            valid: false,
            error: configError,
          },
        };
        output(errorReport, options.json, () => {
          console.error(`Configuration error: ${configError}`);
        });
        return;
      }

      const checkReport = await checkWorkspace(resolvedDir, {
        adapterRegistry: adapters,
        ruleRegistry: rules,
        ...(options.config ? { configFile: options.config } : {}),
      });
      const result = checkReport.analysis;
      if (result.diagnostics.some((d) => d.category === 'incomplete')) {
        process.exitCode = 2;
      }

      const baselineTarget = config?.baseline ?? DEFAULT_BASELINE_FILE;
      let baselineStatus: Record<string, unknown> = {
        path: baselineTarget,
        exists: false,
      };
      try {
        const loaded = await readBaseline(result.root, baselineTarget);
        if (loaded) {
          const currentDigest = computeConfigDigest(config);
          baselineStatus = {
            path: baselineTarget,
            exists: true,
            schemaVersion: loaded.baseline.schemaVersion,
            entries: loaded.baseline.entries.length,
            compatible: loaded.baseline.configDigest === currentDigest,
            baselineConfigDigest: loaded.baseline.configDigest,
            currentConfigDigest: currentDigest,
          };
        }
      } catch (error) {
        baselineStatus = {
          path: baselineTarget,
          exists: true,
          valid: false,
          error: error instanceof Error ? error.message : String(error),
        };
        process.exitCode = 2;
      }

      const report = {
        root: result.root,
        files: result.files.length,
        workspace: result.workspace,
        diagnostics: result.diagnostics,
        configuration: {
          present: config !== undefined,
          valid: true,
          ...(config?.architecture?.preset
            ? { preset: config.architecture.preset }
            : {}),
          activeRules: checkReport.check.activeRules,
        },
        baseline: baselineStatus,
        observations: checkReport.observations,
      };
      output(report, options.json, () => {
        console.log(
          `${report.root}: ${report.files} source files, ${report.diagnostics.length} diagnostics`,
        );
        console.log(
          `Configuration: ${report.configuration.present ? 'valid' : 'default (no archweave.config.json)'}${report.configuration.preset ? `, preset=${report.configuration.preset}` : ''}, activeRules=${report.configuration.activeRules.length}`,
        );
        console.log(
          `Baseline (${baselineTarget}): ${baselineStatus.exists ? `${String(baselineStatus.entries ?? '?')} entries` : 'not found'}`,
        );
        for (const obs of report.observations) {
          console.log(
            `Observed candidate: ${obs.preset} (${obs.confidence}) — ${obs.note}`,
          );
        }
        for (const diagnostic of report.diagnostics) {
          console.error(
            `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
          );
        }
      });
    },
  );

program
  .command('check')
  .description('Evaluate configured architecture boundaries and rules')
  .argument('[directory]', 'project directory', '.')
  .option('--json', 'output structured JSON')
  .option('--baseline [path]', 'compare against baseline file')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--changed', 'report working-tree changes and affected dependents')
  .option('--staged', 'report staged changes and affected dependents')
  .option('--base <ref>', 'report changes relative to a Git commit')
  .action(
    async (
      directory: string,
      options: {
        changed?: boolean;
        staged?: boolean;
        base?: string;
        json?: boolean;
        baseline?: boolean | string;
        preset?: string;
        config?: string;
      },
    ) => {
      const preset = parsePresetOption(options.preset);
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      if (
        [!!options.changed, !!options.staged, !!options.base].filter(Boolean)
          .length > 1
      )
        throw new Error('Use only one of --changed, --staged, or --base');
      const checkOptions = {
        adapterRegistry: adapters,
        ruleRegistry: rules,
        ...(options.config ? { configFile: options.config } : {}),
        ...(preset ? { preset } : {}),
        ...(options.baseline
          ? {
              useBaseline: true,
              ...(typeof options.baseline === 'string'
                ? { baselineFile: options.baseline }
                : {}),
            }
          : {}),
      };
      const mode = options.staged
        ? 'staged'
        : options.base
          ? 'base'
          : options.changed
            ? 'changed'
            : undefined;
      const changeReport = mode
        ? await validateModifiedWorkspace(path.resolve(directory), {
            ...checkOptions,
            mode,
            useSessionCache: true,
            registriesAreStable: true,
            ...(options.base ? { baseRef: options.base } : {}),
          })
        : undefined;
      const sessionSnapshot = changeReport
        ? undefined
        : await runSession(directory, {
            ...(options.config ? { configFile: options.config } : {}),
            ...(preset ? { preset } : {}),
            ...(options.baseline
              ? {
                  useBaseline: true,
                  ...(typeof options.baseline === 'string'
                    ? { baselineFile: options.baseline }
                    : {}),
                }
              : {}),
          });
      const report = changeReport
        ? changeReport.report
        : sessionSnapshot?.report;
      const cacheReport = changeReport
        ? changeReport.persistentCache
        : sessionSnapshot?.persistentCache;
      const executionReport = changeReport
        ? changeReport.execution
        : sessionSnapshot?.execution;
      if (!report) {
        throw new Error('Architecture check analysis report unavailable');
      }

      const incomplete = report.analysis.diagnostics.some(
        (d) => d.category === 'incomplete',
      );
      const passed = report.baselineComparison
        ? report.baselineComparison.summary.passed
        : report.check.summary.passed;

      if (incomplete) process.exitCode = 2;
      else if (!passed) process.exitCode = 1;
      else process.exitCode = 0;

      const payload = {
        schemaVersion: 1,
        root: report.analysis.root,
        ...(report.check.preset ? { preset: report.check.preset } : {}),
        activeRules: report.check.activeRules,
        summary: report.check.summary,
        violations: report.check.violations,
        ...(report.baselineComparison
          ? { baseline: report.baselineComparison }
          : {}),
        diagnostics: report.analysis.diagnostics,
        ...(changeReport
          ? {
              changeValidation: {
                mode: changeReport.mode,
                ...(changeReport.baseCommit
                  ? { baseCommit: changeReport.baseCommit }
                  : {}),
                changes: changeReport.changes,
                modifiedFiles: changeReport.modifiedFiles,
                affectedDependents: changeReport.affectedDependents,
                violationsAffectingChanges:
                  changeReport.violationsAffectingChanges,
                introducedViolations: changeReport.introducedViolations,
                introducedComparison: changeReport.introducedComparison,
                accepted: changeReport.accepted,
                analysisFreshness: changeReport.analysisFreshness,
                analysisComplete: changeReport.analysisComplete,
                changesFullyAssessed: changeReport.changesFullyAssessed,
                submodulesPresent: changeReport.submodulesPresent,
                redactedChanges: changeReport.redactedChanges,
                limitations: changeReport.limitations,
              },
            }
          : {}),
        ...(cacheReport ? { cache: cacheReport } : {}),
        ...(executionReport ? { execution: executionReport } : {}),
        passed: !incomplete && passed,
      };

      output(payload, options.json, () => {
        if (changeReport) {
          console.log(
            `Git change scope (${changeReport.mode}): ${changeReport.changes.length} changes, ${changeReport.affectedDependents.length} affected dependent paths`,
          );
          for (const limitation of changeReport.limitations)
            console.error(`Note: ${limitation}`);
        }
        if (report.baselineComparison) {
          const b = report.baselineComparison.summary;
          console.log(
            `Architecture check (baseline): ${b.new} new (${b.newErrors} errors, ${b.newWarnings} warnings), ${b.existing} baselined, ${b.resolved} resolved, ${b.stale} stale`,
          );
          for (const warning of report.baselineComparison.compatibility
            .warnings) {
            console.error(`Baseline warning: ${warning}`);
          }
          for (const v of report.baselineComparison.new) {
            console.error(
              `[${v.severity.toUpperCase()}] ${v.ruleId} ${v.file}:${v.line}:${v.column} ${v.message}`,
            );
          }
        } else {
          const s = report.check.summary;
          console.log(
            `Architecture check: ${s.errors} errors, ${s.warnings} warnings, ${s.info} info (${report.check.activeRules.length} active rules)`,
          );
          for (const v of report.check.violations) {
            console.error(
              `[${v.severity.toUpperCase()}] ${v.ruleId} ${v.file}:${v.line}:${v.column} ${v.message}`,
            );
          }
        }
        if (cacheReport) {
          console.log(formatCacheSummary(cacheReport));
        }
        if (incomplete) {
          console.error(
            'Analysis incomplete: check diagnostics for skipped inputs.',
          );
        }
      });
    },
  );

const rulesCommand = program
  .command('rules')
  .description('Inspect available architecture rules');

rulesCommand
  .command('list')
  .description('List registered architecture rules')
  .option('--json', 'output structured JSON')
  .option('--category <category>', 'filter rules by category')
  .action((options: { json?: boolean; category?: string }) => {
    const registry = ruleRegistry();
    const rules = options.category
      ? registry.list().filter((rule) => rule.category === options.category)
      : registry.list();
    output({ schemaVersion: 1, rules }, options.json, () => {
      for (const rule of rules) {
        console.log(
          `${rule.id} [${rule.category}, default: ${rule.defaultSeverity}] - ${rule.description}`,
        );
      }
    });
  });

rulesCommand
  .command('explain')
  .description('Explain an architecture rule, its options schema, and examples')
  .argument('<ruleId>', 'rule identifier')
  .option('--json', 'output structured JSON')
  .action((ruleId: string, options: { json?: boolean }) => {
    const explanation = ruleRegistry().explain(ruleId);
    if (!explanation) {
      throw new Error(`Unknown rule: ${ruleId}`);
    }
    output(explanation, options.json, () => {
      console.log(
        `${explanation.id} (${explanation.category}, default: ${explanation.defaultSeverity})`,
      );
      console.log(explanation.description);
      console.log('');
      console.log(`Summary: ${explanation.docs.summary}`);
      console.log(`Rationale: ${explanation.docs.rationale}`);
      const props = Object.entries(explanation.schema.properties);
      if (props.length > 0) {
        console.log('');
        console.log('Options:');
        for (const [name, prop] of props) {
          console.log(
            `  ${name} (${prop.type}${prop.default !== undefined ? `, default: ${JSON.stringify(prop.default)}` : ''}): ${prop.description}`,
          );
        }
      }
      if (explanation.docs.validExamples?.length) {
        console.log('');
        console.log('Valid examples:');
        for (const example of explanation.docs.validExamples) {
          console.log(`  + ${example}`);
        }
      }
      if (explanation.docs.invalidExamples?.length) {
        console.log('');
        console.log('Invalid examples:');
        for (const example of explanation.docs.invalidExamples) {
          console.log(`  - ${example}`);
        }
      }
    });
  });

const baselineCommand = program
  .command('baseline')
  .description('Create and compare architecture violation baselines');

baselineCommand
  .command('create')
  .description('Create or update an architecture violation baseline')
  .argument('[directory]', 'project directory', '.')
  .option('-o, --output <path>', 'baseline file path relative to root')
  .option('--baseline <path>', 'alias for --output')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .option('--json', 'output structured JSON')
  .action(
    async (
      directory: string,
      options: {
        output?: string;
        baseline?: string;
        config?: string;
        preset?: string;
        json?: boolean;
      },
    ) => {
      const preset = parsePresetOption(options.preset);
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const report = await checkWorkspace(path.resolve(directory), {
        adapterRegistry: adapters,
        ruleRegistry: rules,
        ...(options.config ? { configFile: options.config } : {}),
        ...(preset ? { preset } : {}),
      });
      if (
        report.analysis.diagnostics.some((d) => d.category === 'incomplete')
      ) {
        throw new Error(
          'Cannot create a baseline from an incompletely analyzed project',
        );
      }
      const targetPath =
        options.output ??
        options.baseline ??
        report.config?.baseline ??
        DEFAULT_BASELINE_FILE;
      const baseline = createBaseline(report.check);
      const writtenFile = await writeBaseline(
        report.analysis.root,
        baseline,
        targetPath,
      );
      output(
        {
          schemaVersion: 1,
          baselineFile: writtenFile,
          entries: baseline.entries.length,
          configDigest: baseline.configDigest,
        },
        options.json,
        () => {
          console.log(
            `Created baseline ${writtenFile} with ${baseline.entries.length} entries`,
          );
        },
      );
    },
  );

baselineCommand
  .command('compare')
  .description(
    'Compare current architecture violations against a stored baseline',
  )
  .argument('[directory]', 'project directory', '.')
  .option('-b, --baseline <path>', 'baseline file path relative to root')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .option('--json', 'output structured JSON')
  .action(
    async (
      directory: string,
      options: {
        baseline?: string;
        config?: string;
        preset?: string;
        json?: boolean;
      },
    ) => {
      const preset = parsePresetOption(options.preset);
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const report = await checkWorkspace(path.resolve(directory), {
        adapterRegistry: adapters,
        ruleRegistry: rules,
        ...(options.config ? { configFile: options.config } : {}),
        ...(preset ? { preset } : {}),
        useBaseline: true,
        ...(options.baseline ? { baselineFile: options.baseline } : {}),
      });
      const comparison = report.baselineComparison;
      if (!comparison) {
        throw new Error('Baseline comparison unavailable');
      }
      const incomplete = report.analysis.diagnostics.some(
        (d) => d.category === 'incomplete',
      );
      if (incomplete) process.exitCode = 2;
      else if (!comparison.summary.passed) process.exitCode = 1;
      else process.exitCode = 0;

      output(comparison, options.json, () => {
        const s = comparison.summary;
        console.log(
          `Baseline comparison: ${s.new} new (${s.newErrors} errors, ${s.newWarnings} warnings), ${s.existing} existing, ${s.resolved} resolved, ${s.stale} stale`,
        );
        for (const warning of comparison.compatibility.warnings) {
          console.error(`Warning: ${warning}`);
        }
        for (const v of comparison.new) {
          console.error(
            `[NEW ${v.severity.toUpperCase()}] ${v.ruleId} ${v.file}:${v.line}:${v.column} ${v.message}`,
          );
        }
      });
    },
  );

for (const name of ['scan', 'graph'] as const) {
  program
    .command(name)
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON')
    .action(async (directory: string, options: { json?: boolean }) => {
      const snapshot = await analyze(directory);
      const result = snapshot.report.analysis;
      output(
        name === 'graph'
          ? {
              ...result,
              graph: snapshot.report.graph,
              cache: snapshot.persistentCache,
              execution: snapshot.execution,
            }
          : {
              ...result,
              cache: snapshot.persistentCache,
              execution: snapshot.execution,
            },
        options.json,
        () => {
          console.log(
            `${result.files.length} files, ${result.edges.length} dependencies, ${result.cycles.length} cycles, ${result.diagnostics.length} diagnostics`,
          );
          console.log(formatCacheSummary(snapshot.persistentCache));
          for (const pkg of result.workspace.packages) {
            console.log(
              `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
            );
          }
          for (const warning of result.workspace.warnings) {
            console.error(`Workspace: ${warning}`);
          }
          for (const diagnostic of result.diagnostics) {
            console.error(
              `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
            );
          }
          if (name === 'graph') {
            for (const edge of result.edges) {
              console.log(
                `${edge.from} -> ${edge.to ?? edge.specifier} (${edge.resolution}, ${edge.kind})`,
              );
            }
          }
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
      const snapshot = await analyze(directory);
      const result = snapshot.report.analysis;
      const symbols = searchSymbols(result.symbols, query);
      output(
        {
          query,
          symbols,
          cache: snapshot.persistentCache,
          execution: snapshot.execution,
        },
        options.json,
        () => {
          for (const symbol of symbols) {
            console.log(
              `${symbol.file}:${symbol.line}:${symbol.column} ${symbol.kind} ${symbol.name}`,
            );
          }
        },
      );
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
        if (!/^\d+$/.test(options.depth)) {
          throw new Error('Depth must be an integer between 0 and 100');
        }
        const snapshot = await analyze(directory);
        const result = snapshot.report.analysis;
        const query = queryFileDependencies(
          snapshot.report.graph,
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
            cache: snapshot.persistentCache,
            execution: snapshot.execution,
          },
          options.json,
          () => {
            if (name === 'impact') {
              console.log(
                'Potential static impact; runtime coverage is not guaranteed.',
              );
            }
            console.log(formatCacheSummary(snapshot.persistentCache));
            for (const item of query.items) {
              console.log(
                `${item.file}: ${item.path.nodes.map((node) => node.key).join(' -> ')}`,
              );
            }
          },
        );
      },
    );
}

program
  .command('context')
  .description('Retrieve deterministic context for a task')
  .argument('<query>', 'task or symbol search terms')
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .option('--max-files <count>', 'maximum number of files')
  .option('--max-tokens <count>', 'estimated response token budget')
  .option('--ranking-weights <json>', 'JSON object of ranking signal weights')
  .option('--depth <depth>', 'static relationship traversal depth (0–5)')
  .option('--impact', 'include static dependents')
  .action(
    async (
      query: string,
      directory: string,
      options: {
        json?: boolean;
        maxFiles?: string;
        maxTokens?: string;
        rankingWeights?: string;
        depth?: string;
        impact?: boolean;
      },
    ) => {
      const numberOption = (value: string | undefined, label: string) => {
        if (value === undefined) return undefined;
        if (!/^\d+$/.test(value))
          throw new Error(`${label} must be a positive integer`);
        return Number(value);
      };
      let weights: Record<string, number> | undefined;
      if (options.rankingWeights !== undefined) {
        if (options.rankingWeights.length > 2000)
          throw new Error('ranking-weights is too long');
        const parsed: unknown = JSON.parse(options.rankingWeights);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed) ||
          Object.values(parsed).some((value) => typeof value !== 'number')
        )
          throw new Error(
            'ranking-weights must be a JSON object of numeric weights',
          );
        weights = Object.fromEntries(
          Object.entries(parsed).map(([key, value]) => [key, Number(value)]),
        );
      }
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const snapshot = await runSession(directory);
      const report = snapshot.report;
      const bundle = buildContext(
        report,
        {
          root: report.analysis.root,
          query,
          maxFiles: numberOption(options.maxFiles, 'max-files'),
          maxTokens: numberOption(options.maxTokens, 'max-tokens'),
          includeImpact: options.impact,
          ...(options.depth === undefined
            ? {}
            : { traversalDepth: numberOption(options.depth, 'depth') }),
          ...(weights ? { rankingWeights: weights } : {}),
        },
        { ruleRegistry: rules },
      );
      if (
        report.analysis.diagnostics.some(
          (diagnostic) => diagnostic.category === 'incomplete',
        )
      )
        process.exitCode = 2;
      output(
        {
          ...bundle,
          cache: snapshot.persistentCache,
          execution: snapshot.execution,
        },
        options.json,
        () => {
          console.log(formatCacheSummary(snapshot.persistentCache));
          for (const file of bundle.files)
            console.log(
              `${file.file} (${file.score}): ${file.relevanceReason}`,
            );
          for (const limitation of bundle.limitations)
            console.error(`Note: ${limitation}`);
        },
      );
    },
  );

program
  .command('suggest-location')
  .description('Suggest candidate paths from existing architecture and files')
  .argument('[directory]', 'workspace directory', '.')
  .requiredOption('--package <path>', 'workspace-relative package path, or .')
  .requiredOption('--module <name>', 'configured module name')
  .requiredOption('--entity-type <type>', 'entity type, such as service')
  .requiredOption('--name <name>', 'proposed safe filename')
  .option('--json', 'output structured JSON')
  .action(
    async (
      directory: string,
      options: {
        package: string;
        module: string;
        entityType: string;
        name: string;
        json?: boolean;
      },
    ) => {
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const report = await checkWorkspace(path.resolve(directory), {
        adapterRegistry: adapters,
        ruleRegistry: rules,
      });
      const result = suggestFileLocations(
        report,
        {
          root: report.analysis.root,
          packagePath: options.package,
          module: options.module,
          entityType: options.entityType,
          proposedName: options.name,
        },
        { ruleRegistry: rules },
      );
      if (
        report.analysis.diagnostics.some(
          (diagnostic) => diagnostic.category === 'incomplete',
        )
      )
        process.exitCode = 2;
      output(result, options.json, () => {
        for (const suggestion of result.suggestions)
          console.log(
            `${suggestion.file} (${suggestion.confidence}): ${suggestion.evidence.map((item) => item.detail).join('; ')}`,
          );
        for (const limitation of result.limitations)
          console.error(`Note: ${limitation}`);
      });
    },
  );

const agents = program
  .command('agents')
  .description('Manage project-local agent guidance');
for (const name of ['init', 'sync'] as const) {
  agents
    .command(name)
    .argument('[directory]', 'workspace directory', '.')
    .option('--dry-run', 'preview without writing')
    .option('--json', 'output structured JSON')
    .action(
      async (
        directory: string,
        options: { dryRun?: boolean; json?: boolean },
      ) => {
        const plan = await planAgentSync(path.resolve(directory));
        for (const change of plan.changes) {
          if (!change.changed) continue;
          if (!options.json) console.log(change.diff);
          else if (!options.dryRun) console.error(change.diff);
        }
        const result = options.dryRun ? undefined : await applyAgentSync(plan);
        if (options.json)
          console.log(
            JSON.stringify(
              {
                dryRun: !!options.dryRun,
                changes: plan.changes,
                ...(result ? { result } : {}),
              },
              null,
              2,
            ),
          );
        else if (options.dryRun) console.log('Dry run: no files changed.');
        else console.log(`Updated ${result?.written.length ?? 0} file(s).`);
      },
    );
}

function buildIndexPayload(snapshot: AnalysisSessionSnapshot) {
  return {
    schemaVersion: 1,
    root: snapshot.report.analysis.root,
    freshness: snapshot.freshness,
    analyzedAt: snapshot.analyzedAt,
    complete: snapshot.complete,
    analysisGeneration: snapshot.execution.analysisGeneration,
    cache: snapshot.persistentCache,
    execution: snapshot.execution,
    metrics: {
      files: snapshot.report.analysis.files.length,
      candidateFiles: snapshot.report.analysis.candidateFiles.length,
      packages: snapshot.report.analysis.workspace.packages.length,
      dependencies: snapshot.report.analysis.edges.length,
      symbols: snapshot.report.analysis.symbols.length,
      exports: snapshot.report.analysis.exports.length,
      diagnostics: snapshot.report.analysis.diagnostics.length,
      violations: snapshot.report.check.violations.length,
    },
  };
}

function printIndexHuman(
  label: string,
  payload: ReturnType<typeof buildIndexPayload>,
): void {
  console.log(
    `${label}: ${payload.metrics.files} files, ${payload.metrics.dependencies} dependencies, ${payload.metrics.symbols} symbols (generation=${payload.analysisGeneration ?? 'unverified'})`,
  );
  console.log(formatCacheSummary(payload.cache));
  if (payload.cache.reusedRecords.length > 0) {
    console.log(`Reused records: ${payload.cache.reusedRecords.join(', ')}`);
  }
  if (payload.cache.invalidatedRecords.length > 0) {
    console.log(
      `Invalidated records: ${payload.cache.invalidatedRecords.join(', ')}`,
    );
  }
  if (payload.cache.recomputedRecords.length > 0) {
    console.log(
      `Recomputed records: ${payload.cache.recomputedRecords.join(', ')}`,
    );
  }
  if (payload.cache.fallbackReasons.length > 0) {
    for (const reason of payload.cache.fallbackReasons) {
      console.log(`Note: ${reason}`);
    }
  }
}

const indexCommand = program
  .command('index')
  .description('Build, inspect, or rebuild the persistent workspace index')
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .action(
    async (
      directory: string,
      options: { json?: boolean; config?: string; preset?: string },
    ) => {
      const preset = parsePresetOption(options.preset);
      const snapshot = await runSession(directory, {
        ...(options.config ? { configFile: options.config } : {}),
        ...(preset ? { preset } : {}),
      });
      if (snapshot.persistentCache.status === 'unsafe') {
        process.exitCode = 2;
      }
      const payload = buildIndexPayload(snapshot);
      output(payload, options.json, () => {
        printIndexHuman('Index ready', payload);
      });
    },
  );

function mergeIndexOptions(options: {
  json?: boolean;
  config?: string;
  preset?: string;
}): { json?: boolean; config?: string; preset?: string } {
  const parent = indexCommand.opts<{
    json?: boolean;
    config?: string;
    preset?: string;
  }>();
  return {
    json: options.json ?? parent.json,
    config: options.config ?? parent.config,
    preset: options.preset ?? parent.preset,
  };
}

indexCommand
  .command('rebuild')
  .description(
    'Safely clear cache and rebuild the workspace index from scratch',
  )
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .action(
    async (
      directory: string,
      rawOptions: { json?: boolean; config?: string; preset?: string },
    ) => {
      const options = mergeIndexOptions(rawOptions);
      const preset = parsePresetOption(options.preset);
      const resolvedDir = path.resolve(directory);
      await clearAnalysisCache(resolvedDir);
      const snapshot = await runSession(resolvedDir, {
        ...(options.config ? { configFile: options.config } : {}),
        ...(preset ? { preset } : {}),
        forceFullRebuild: true,
      });
      if (snapshot.persistentCache.status === 'unsafe') {
        process.exitCode = 2;
      }
      const payload = buildIndexPayload(snapshot);
      output(payload, options.json, () => {
        printIndexHuman('Index rebuilt', payload);
      });
    },
  );

indexCommand
  .command('status')
  .description(
    'Inspect persistent index status and input freshness without rebuilding',
  )
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .action(
    async (
      directory: string,
      rawOptions: { json?: boolean; config?: string; preset?: string },
    ) => {
      const options = mergeIndexOptions(rawOptions);
      const preset = parsePresetOption(options.preset);
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const report = await inspectPersistentCacheStatus(
        path.resolve(directory),
        {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
        },
      );
      if (report.status === 'unsafe') {
        process.exitCode = 2;
      }
      output(report, options.json, () => {
        console.log(
          `Index status: ${report.status} (hit=${report.hit}, compatible=${report.compatible}, size=${report.cacheSizeBytes}B, generation=${report.analysisGeneration ?? 'none'})`,
        );
        console.log(`Trust model: ${report.trustModel}`);
        if (report.reusedRecords.length > 0) {
          console.log(`Reusable records: ${report.reusedRecords.join(', ')}`);
        }
        if (report.invalidatedRecords.length > 0) {
          console.log(
            `Invalidated records: ${report.invalidatedRecords.join(', ')}`,
          );
        }
        if (report.recomputedRecords.length > 0) {
          console.log(
            `Recomputed records: ${report.recomputedRecords.join(', ')}`,
          );
        }
        for (const reason of report.fallbackReasons) {
          console.log(`Note: ${reason}`);
        }
      });
    },
  );

const cacheCommand = program
  .command('cache')
  .description('Inspect or safely clear persistent analysis cache');

cacheCommand
  .command('status')
  .description(
    'Inspect persistent cache compatibility, size, and validation status',
  )
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .option('--config <path>', 'path to configuration file relative to root')
  .option('--preset <preset>', 'explicitly apply an architecture preset')
  .action(
    async (
      directory: string,
      options: { json?: boolean; config?: string; preset?: string },
    ) => {
      const preset = parsePresetOption(options.preset);
      const adapters = adapterRegistry();
      const rules = ruleRegistry(adapters);
      const report = await inspectPersistentCacheStatus(
        path.resolve(directory),
        {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
        },
      );
      if (report.status === 'unsafe') {
        process.exitCode = 2;
      }
      output(report, options.json, () => {
        console.log(
          `Cache (${report.cacheDirectory}): exists=${report.exists}, status=${report.status}, hit=${report.hit}, compatible=${report.compatible}, size=${report.cacheSizeBytes}B, generations=${report.generationCount}`,
        );
        console.log(
          `Versions: schema=${report.cacheSchemaVersion}, analyzer=${report.analyzerVersion}, typescript=${report.typescriptVersion}, graphSchema=${report.graphSchemaVersion}`,
        );
        console.log(`Trust model: ${report.trustModel}`);
        for (const reason of report.fallbackReasons) {
          console.log(`Note: ${reason}`);
        }
      });
    },
  );

cacheCommand
  .command('clear')
  .description('Safely remove validated ArchWeave-owned cache files')
  .argument('[directory]', 'workspace directory', '.')
  .option('--json', 'output structured JSON')
  .action(async (directory: string, options: { json?: boolean }) => {
    const result = await clearAnalysisCache(path.resolve(directory));
    output({ schemaVersion: 1, ...result }, options.json, () => {
      if (!result.existed) {
        console.log(`Cache already absent (${result.cacheDirectory}).`);
      } else {
        console.log(
          `Cleared ${result.removedFiles} cache file(s) (${result.removedBytes} bytes) from ${result.cacheDirectory}. Preserved: ${result.preserved.join(', ')}.`,
        );
      }
    });
  });

program
  .command('mcp')
  .description('Model Context Protocol integration')
  .command('serve')
  .argument('[directory]', 'workspace directory', '.')
  .description('Serve read-only MCP over stdio')
  .action(async (directory: string) => {
    const { serveMcpStdio } = await import('@archweave/mcp');
    await serveMcpStdio(path.resolve(directory));
  });

program.parseAsync().catch((error: unknown) => {
  if (error instanceof CommanderError) {
    process.exitCode = error.exitCode === 0 ? 0 : 2;
    return;
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
