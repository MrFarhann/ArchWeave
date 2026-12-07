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
  DEFAULT_GRAPH_HTML_FILE,
  initializeProject,
  inspectArchitectureCandidates,
  inspectPersistentCacheStatus,
  queryFileDependencies,
  readBaseline,
  readProjectConfig,
  searchSymbols,
  suggestFileLocations,
  writeBaseline,
  writeGraphHtml,
  writeGraphJson,
  validateModifiedWorkspace,
  type AnalysisProgressCallback,
  type AnalysisSessionSnapshot,
  type ArchitecturePreset,
  type CheckWorkspaceOptions,
  type ProjectConfig,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '@archweave/language-adapters';
import { registerFrameworkDetectionAdapters } from '@archweave/framework-adapters';
import {
  formatCacheLine,
  formatHumanReport,
  formatViolationLine,
} from './format.js';
import { withTerminalProgress } from './progress.js';

const program = new Command();
program
  .name('archweave')
  .description('Local architecture analysis for JavaScript and TypeScript')
  .version('0.1.0')
  .option('--no-progress', 'disable interactive terminal progress output')
  .exitOverride();

function withProgressOption(command: Command): Command {
  return command.option(
    '--no-progress',
    'disable interactive terminal progress output',
  );
}

function isProgressDisabled(
  command: Command,
  options: { json?: boolean; progress?: boolean },
): boolean {
  if (options.json) return true;
  if (
    command.getOptionValueSource('progress') === 'cli' &&
    options.progress === false
  ) {
    return true;
  }
  if (
    program.getOptionValueSource('progress') === 'cli' &&
    program.opts<{ progress?: boolean }>().progress === false
  ) {
    return true;
  }
  return false;
}

async function runWithProgress<T>(
  command: Command,
  options: { json?: boolean; progress?: boolean },
  action: (onProgress: AnalysisProgressCallback) => Promise<T>,
  initialMessage?: string,
): Promise<T> {
  return withTerminalProgress(
    {
      json: options.json,
      noProgress: isProgressDisabled(command, options),
    },
    action,
    initialMessage,
  );
}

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

async function analyze(
  directory: string,
  configFile?: string,
  persistentCache = true,
  onProgress?: AnalysisProgressCallback,
) {
  return runSession(directory, {
    ...(configFile ? { configFile } : {}),
    ...(onProgress ? { onProgress } : {}),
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

withProgressOption(
  program
    .command('init')
    .description('Create a data-only project configuration')
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON')
    .option('--preset <preset>', 'architecture preset to configure')
    .option('-y, --yes', 'initialize non-interactively using flags/defaults')
    .option('--non-interactive', 'alias for --yes'),
).action(
  async (
    directory: string,
    options: {
      json?: boolean;
      preset?: string;
      yes?: boolean;
      nonInteractive?: boolean;
      progress?: boolean;
    },
    command: Command,
  ) => {
    let preset = parsePresetOption(options.preset);
    const sessionSnapshot = await runWithProgress(
      command,
      options,
      (onProgress) => analyze(directory, undefined, false, onProgress),
      'Analyzing project for configuration',
    );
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
        console.log(
          formatHumanReport('Project Initialized', [
            {
              title: 'Configuration',
              rows: [
                ['Config file', file],
                ['Preset', preset ?? 'none (data-only)'],
                ['Files discovered', analysis.files.length],
              ],
            },
            {
              title: 'Packages',
              lines: analysis.workspace.packages.map(
                (pkg) =>
                  `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
              ),
            },
          ]),
        );
      },
    );
  },
);

withProgressOption(
  program
    .command('doctor')
    .description(
      'Inspect configuration, baseline compatibility, and project discovery',
    )
    .argument('[directory]', 'project directory', '.')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--json', 'output structured JSON'),
).action(
  async (
    directory: string,
    options: { config?: string; json?: boolean; progress?: boolean },
    command: Command,
  ) => {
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

    const checkReport = await runWithProgress(
      command,
      options,
      (onProgress) =>
        checkWorkspace(resolvedDir, {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          ...(options.config ? { configFile: options.config } : {}),
          onProgress,
        }),
      'Inspecting workspace',
    );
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
      const incompleteCount = result.diagnostics.filter(
        (d) => d.category === 'incomplete',
      ).length;
      console.log(
        formatHumanReport('Workspace Doctor', [
          {
            title: 'Workspace',
            rows: [
              ['Root', report.root],
              ['Files discovered', report.files],
              ['Packages', result.workspace.packages.length],
              ['Diagnostics', report.diagnostics.length],
              ['Incomplete', incompleteCount],
            ],
          },
          {
            title: 'Configuration',
            rows: [
              [
                'Config',
                report.configuration.present
                  ? 'valid'
                  : 'default (no archweave.config.json)',
              ],
              ['Preset', report.configuration.preset ?? 'none'],
              ['Active rules', report.configuration.activeRules.length],
            ],
          },
          {
            title: 'Baseline',
            rows: [
              ['Path', baselineTarget],
              [
                'Status',
                baselineStatus.exists
                  ? `${String(baselineStatus.entries ?? '?')} entries (${baselineStatus.compatible ? 'compatible' : 'incompatible'})`
                  : 'not found',
              ],
            ],
          },
          {
            title: 'Observed Candidates (Not Enforced)',
            lines: report.observations.map(
              (obs) => `${obs.preset} (${obs.confidence}) — ${obs.note}`,
            ),
          },
        ]),
      );
      for (const diagnostic of report.diagnostics) {
        console.error(
          `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
        );
      }
    });
  },
);

withProgressOption(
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
    .option('--base <ref>', 'report changes relative to a Git commit'),
).action(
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
      progress?: boolean;
    },
    command: Command,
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
    const { changeReport, sessionSnapshot } = await runWithProgress(
      command,
      options,
      async (onProgress) => {
        const cr = mode
          ? await validateModifiedWorkspace(path.resolve(directory), {
              ...checkOptions,
              mode,
              useSessionCache: true,
              registriesAreStable: true,
              onProgress,
              ...(options.base ? { baseRef: options.base } : {}),
            })
          : undefined;
        const ss = cr
          ? undefined
          : await runSession(directory, {
              ...(options.config ? { configFile: options.config } : {}),
              ...(preset ? { preset } : {}),
              onProgress,
              ...(options.baseline
                ? {
                    useBaseline: true,
                    ...(typeof options.baseline === 'string'
                      ? { baselineFile: options.baseline }
                      : {}),
                  }
                : {}),
            });
        return { changeReport: cr, sessionSnapshot: ss };
      },
      'Checking architecture boundaries',
    );
    const report = changeReport ? changeReport.report : sessionSnapshot?.report;
    const cacheReport = changeReport
      ? changeReport.persistentCache
      : sessionSnapshot?.persistentCache;
    const executionReport = changeReport
      ? changeReport.execution
      : sessionSnapshot?.execution;
    if (!report) {
      throw new Error('Architecture check analysis report unavailable');
    }

    const incompleteCount = report.analysis.diagnostics.filter(
      (d) => d.category === 'incomplete',
    ).length;
    const incomplete = incompleteCount > 0;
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
      const s = report.check.summary;
      const violationLines = report.baselineComparison
        ? report.baselineComparison.new.map((v) =>
            formatViolationLine(v, 'NEW'),
          )
        : report.check.violations.map((v) => formatViolationLine(v));
      const hints: string[] = [];
      if (incomplete) {
        hints.push(
          'Inspect diagnostics on stderr for skipped or oversized inputs.',
        );
      } else if (!passed && !report.baselineComparison) {
        hints.push(
          'Resolve the reported violations or run "archweave baseline create" to record existing debt.',
        );
      }
      console.log(
        formatHumanReport(
          'Architecture Check',
          [
            {
              title: 'Workspace',
              rows: [
                ['Files analyzed', report.analysis.files.length],
                ['Symbols discovered', report.analysis.symbols.length],
                ['Dependencies', report.analysis.edges.length],
                ['Packages', report.analysis.workspace.packages.length],
              ],
            },
            {
              title: 'Architecture',
              rows: [
                ['Preset', report.check.preset ?? 'custom / none'],
                ['Active rules', report.check.activeRules.length],
                [
                  'Violations',
                  `${s.total} (${s.errors} errors, ${s.warnings} warnings, ${s.info} info)`,
                ],
                ['Status', !incomplete && passed ? 'passed' : 'failed'],
              ],
            },
            ...(report.baselineComparison
              ? [
                  {
                    title: 'Baseline',
                    rows: [
                      [
                        'New',
                        `${report.baselineComparison.summary.new} (${report.baselineComparison.summary.newErrors} errors, ${report.baselineComparison.summary.newWarnings} warnings)`,
                      ] as const,
                      [
                        'Baselined',
                        report.baselineComparison.summary.existing,
                      ] as const,
                      [
                        'Resolved',
                        report.baselineComparison.summary.resolved,
                      ] as const,
                      [
                        'Stale',
                        report.baselineComparison.summary.stale,
                      ] as const,
                    ],
                  },
                ]
              : []),
            ...(changeReport
              ? [
                  {
                    title: 'Git Changes',
                    rows: [
                      ['Mode', changeReport.mode] as const,
                      ['Selected paths', changeReport.changes.length] as const,
                      [
                        'Affected dependents',
                        changeReport.affectedDependents.length,
                      ] as const,
                      [
                        'Changes assessed',
                        changeReport.changesFullyAssessed ? 'yes' : 'partial',
                      ] as const,
                    ],
                  },
                ]
              : []),
            {
              title: 'Violations',
              lines: violationLines,
            },
            {
              title: 'Diagnostics',
              rows: [
                ['Total', report.analysis.diagnostics.length],
                ['Incomplete', incompleteCount],
              ],
            },
            {
              title: 'Analysis',
              rows: [
                ['Mode', executionReport?.analysisMode ?? 'full'],
                ...(cacheReport
                  ? [['Cache', formatCacheLine(cacheReport)] as const]
                  : []),
                ...(sessionSnapshot
                  ? [['Freshness', sessionSnapshot.freshness] as const]
                  : []),
              ],
            },
          ],
          hints,
        ),
      );
      if (changeReport) {
        for (const limitation of changeReport.limitations) {
          console.error(`Note: ${limitation}`);
        }
      }
      if (report.baselineComparison) {
        for (const warning of report.baselineComparison.compatibility
          .warnings) {
          console.error(`Baseline warning: ${warning}`);
        }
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

withProgressOption(
  baselineCommand
    .command('create')
    .description('Create or update an architecture violation baseline')
    .argument('[directory]', 'project directory', '.')
    .option('-o, --output <path>', 'baseline file path relative to root')
    .option('--baseline <path>', 'alias for --output')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--preset <preset>', 'explicitly apply an architecture preset')
    .option('--json', 'output structured JSON'),
).action(
  async (
    directory: string,
    options: {
      output?: string;
      baseline?: string;
      config?: string;
      preset?: string;
      json?: boolean;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const preset = parsePresetOption(options.preset);
    const adapters = adapterRegistry();
    const rules = ruleRegistry(adapters);
    const report = await runWithProgress(
      command,
      options,
      (onProgress) =>
        checkWorkspace(path.resolve(directory), {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
          onProgress,
        }),
      'Creating architecture baseline',
    );
    if (report.analysis.diagnostics.some((d) => d.category === 'incomplete')) {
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
          formatHumanReport('Baseline Created', [
            {
              title: 'Baseline',
              rows: [
                ['File', writtenFile],
                ['Entries', baseline.entries.length],
                ['Config digest', baseline.configDigest],
              ],
            },
          ]),
        );
      },
    );
  },
);

withProgressOption(
  baselineCommand
    .command('compare')
    .description(
      'Compare current architecture violations against a stored baseline',
    )
    .argument('[directory]', 'project directory', '.')
    .option('-b, --baseline <path>', 'baseline file path relative to root')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--preset <preset>', 'explicitly apply an architecture preset')
    .option('--json', 'output structured JSON'),
).action(
  async (
    directory: string,
    options: {
      baseline?: string;
      config?: string;
      preset?: string;
      json?: boolean;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const preset = parsePresetOption(options.preset);
    const adapters = adapterRegistry();
    const rules = ruleRegistry(adapters);
    const report = await runWithProgress(
      command,
      options,
      (onProgress) =>
        checkWorkspace(path.resolve(directory), {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
          useBaseline: true,
          ...(options.baseline ? { baselineFile: options.baseline } : {}),
          onProgress,
        }),
      'Comparing against baseline',
    );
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
        formatHumanReport('Baseline Comparison', [
          {
            title: 'Summary',
            rows: [
              [
                'New',
                `${s.new} (${s.newErrors} errors, ${s.newWarnings} warnings)`,
              ],
              ['Existing', s.existing],
              ['Resolved', s.resolved],
              ['Stale', s.stale],
              [
                'Compatible',
                comparison.compatibility.compatible ? 'yes' : 'no',
              ],
              ['Status', !incomplete && s.passed ? 'passed' : 'failed'],
            ],
          },
          {
            title: 'New Violations',
            lines: comparison.new.map((v) => formatViolationLine(v, 'NEW')),
          },
        ]),
      );
      for (const warning of comparison.compatibility.warnings) {
        console.error(`Warning: ${warning}`);
      }
    });
  },
);

for (const name of ['scan', 'graph'] as const) {
  const commandSpec = program
    .command(name)
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON');
  if (name === 'graph') {
    commandSpec
      .option(
        '-o, --output <path>',
        'write structured JSON graph output to a workspace-relative file',
      )
      .option(
        '--html [path]',
        `write an offline interactive HTML graph viewer (default: ${DEFAULT_GRAPH_HTML_FILE})`,
      );
  }
  withProgressOption(commandSpec).action(
    async (
      directory: string,
      options: {
        json?: boolean;
        progress?: boolean;
        output?: string;
        html?: boolean | string;
      },
      command: Command,
    ) => {
      const snapshot = await runWithProgress(
        command,
        options,
        (onProgress) => analyze(directory, undefined, true, onProgress),
        name === 'graph' ? 'Building workspace graph' : 'Scanning workspace',
      );
      const result = snapshot.report.analysis;
      const graphPayload =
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
            };

      if (
        name === 'graph' &&
        (options.output !== undefined || options.html !== undefined)
      ) {
        const root = snapshot.report.analysis.root;
        const writtenJsonFile =
          options.output !== undefined
            ? await writeGraphJson(root, graphPayload, options.output)
            : undefined;
        const writtenHtmlFile =
          options.html !== undefined
            ? await writeGraphHtml(
                root,
                snapshot.report,
                typeof options.html === 'string'
                  ? options.html
                  : DEFAULT_GRAPH_HTML_FILE,
                { ruleRegistry: ruleRegistry() },
              )
            : undefined;

        output(
          {
            schemaVersion: 1,
            ...(writtenJsonFile ? { outputFile: writtenJsonFile } : {}),
            ...(writtenHtmlFile ? { htmlFile: writtenHtmlFile } : {}),
            files: result.files.length,
            dependencies: result.edges.length,
            graphNodes: snapshot.report.graph.nodes.length,
            graphEdges: snapshot.report.graph.edges.length,
            cycles: result.cycles.length,
            runtimeCycles: result.runtimeCycles.length,
            violations: snapshot.report.check.summary.total,
            cache: snapshot.persistentCache,
            execution: snapshot.execution,
          },
          options.json,
          () => {
            console.log(
              formatHumanReport(
                'Dependency Graph',
                [
                  {
                    title: 'Workspace',
                    rows: [
                      ['Files analyzed', result.files.length],
                      ['Dependencies', result.edges.length],
                      ['Cycles', result.cycles.length],
                      ['Runtime cycles', result.runtimeCycles.length],
                      ['Violations', snapshot.report.check.summary.total],
                      ['Diagnostics', result.diagnostics.length],
                    ],
                  },
                  {
                    title: 'Output',
                    rows: [
                      ...(writtenJsonFile
                        ? ([['JSON file', writtenJsonFile]] as const)
                        : []),
                      ...(writtenHtmlFile
                        ? ([['HTML file', writtenHtmlFile]] as const)
                        : []),
                    ],
                  },
                  {
                    title: 'Analysis',
                    rows: [
                      ['Mode', snapshot.execution.analysisMode],
                      ['Cache', formatCacheLine(snapshot.persistentCache)],
                      ['Freshness', snapshot.freshness],
                    ],
                  },
                ],
                writtenHtmlFile
                  ? [
                      'Open the HTML file in your browser to inspect the dependency graph offline.',
                    ]
                  : [],
              ),
            );
          },
        );
        return;
      }

      output(graphPayload, options.json, () => {
        console.log(
          formatHumanReport(
            name === 'graph' ? 'Dependency Graph' : 'Workspace Scan',
            [
              {
                title: 'Workspace',
                rows: [
                  ['Files analyzed', result.files.length],
                  ['Dependencies', result.edges.length],
                  ['Cycles', result.cycles.length],
                  ['Runtime cycles', result.runtimeCycles.length],
                  ['Diagnostics', result.diagnostics.length],
                ],
              },
              {
                title: 'Packages',
                lines: result.workspace.packages.map(
                  (pkg) =>
                    `${pkg.path}: ${pkg.adapters.map((adapter) => adapter.adapter).join(', ') || 'no adapters detected'}`,
                ),
              },
              ...(name === 'graph'
                ? [
                    {
                      title: 'Edges',
                      lines: result.edges.map(
                        (edge) =>
                          `${edge.from} -> ${edge.to ?? edge.specifier} (${edge.resolution}, ${edge.kind})`,
                      ),
                    },
                  ]
                : []),
              {
                title: 'Analysis',
                rows: [
                  ['Mode', snapshot.execution.analysisMode],
                  ['Cache', formatCacheLine(snapshot.persistentCache)],
                  ['Freshness', snapshot.freshness],
                ],
              },
            ],
          ),
        );
        for (const warning of result.workspace.warnings) {
          console.error(`Workspace: ${warning}`);
        }
        for (const diagnostic of result.diagnostics) {
          console.error(
            `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
          );
        }
      });
    },
  );
}

withProgressOption(
  program
    .command('search')
    .description('Search discovered symbol names')
    .argument('<query>', 'symbol name or substring')
    .argument('[directory]', 'project directory', '.')
    .option('--json', 'output structured JSON'),
).action(
  async (
    query: string,
    directory: string,
    options: { json?: boolean; progress?: boolean },
    command: Command,
  ) => {
    const snapshot = await runWithProgress(
      command,
      options,
      (onProgress) => analyze(directory, undefined, true, onProgress),
      'Searching symbols',
    );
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
        console.log(
          formatHumanReport('Symbol Search', [
            {
              title: 'Query',
              rows: [
                ['Term', query],
                ['Matches', symbols.length],
              ],
            },
            {
              title: 'Symbols',
              lines: symbols.map(
                (symbol) =>
                  `${symbol.file}:${symbol.line}:${symbol.column} ${symbol.kind} ${symbol.name}`,
              ),
            },
            {
              title: 'Analysis',
              rows: [
                ['Mode', snapshot.execution.analysisMode],
                ['Cache', formatCacheLine(snapshot.persistentCache)],
              ],
            },
          ]),
        );
      },
    );
  },
);

for (const name of ['dependencies', 'dependents', 'impact'] as const) {
  withProgressOption(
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
      .option('--runtime-only', 'follow runtime dependencies only'),
  ).action(
    async (
      file: string,
      directory: string,
      options: {
        json?: boolean;
        depth: string;
        runtimeOnly?: boolean;
        progress?: boolean;
      },
      command: Command,
    ) => {
      if (!/^\d+$/.test(options.depth)) {
        throw new Error('Depth must be an integer between 0 and 100');
      }
      const snapshot = await runWithProgress(
        command,
        options,
        (onProgress) => analyze(directory, undefined, true, onProgress),
        `Querying ${name}`,
      );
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
          console.log(
            formatHumanReport(
              name === 'impact'
                ? 'Static Impact'
                : name === 'dependencies'
                  ? 'File Dependencies'
                  : 'File Dependents',
              [
                {
                  title: 'Target',
                  rows: [
                    ['File', query.file],
                    ['Direction', query.direction],
                    ['Depth', query.depth],
                    ['Matches', query.items.length],
                  ],
                },
                {
                  title: 'Paths',
                  lines: query.items.map(
                    (item) =>
                      `${item.file}: ${item.path.nodes.map((node) => node.key).join(' -> ')}`,
                  ),
                },
                {
                  title: 'Analysis',
                  rows: [
                    ['Mode', snapshot.execution.analysisMode],
                    ['Cache', formatCacheLine(snapshot.persistentCache)],
                  ],
                },
              ],
            ),
          );
          if (name === 'impact') {
            console.error(
              'Note: Potential static impact; runtime coverage is not guaranteed.',
            );
          }
        },
      );
    },
  );
}

withProgressOption(
  program
    .command('context')
    .description('Retrieve deterministic context for a task')
    .argument('<query>', 'task or symbol search terms')
    .argument('[directory]', 'workspace directory', '.')
    .option('--json', 'output structured JSON')
    .option(
      '--profile <profile>',
      'context retrieval profile: compact, standard, detailed',
    )
    .option(
      '--task <kind>',
      'task kind: auto, edit, add-feature, refactor, fix-violation, investigate-dependency',
    )
    .option('--no-tests', 'exclude related test files from selection')
    .option('--max-files <count>', 'maximum number of files')
    .option('--max-tokens <count>', 'estimated response token budget')
    .option('--ranking-weights <json>', 'JSON object of ranking signal weights')
    .option('--depth <depth>', 'static relationship traversal depth (0–5)')
    .option('--impact', 'include static dependents'),
).action(
  async (
    query: string,
    directory: string,
    options: {
      json?: boolean;
      profile?: string;
      task?: string;
      tests?: boolean;
      maxFiles?: string;
      maxTokens?: string;
      rankingWeights?: string;
      depth?: string;
      impact?: boolean;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const numberOption = (value: string | undefined, label: string) => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value))
        throw new Error(`${label} must be a positive integer`);
      return Number(value);
    };
    const validProfiles = new Set(['compact', 'standard', 'detailed']);
    if (options.profile !== undefined && !validProfiles.has(options.profile))
      throw new Error('profile must be one of compact, standard, detailed');
    const validTasks = new Set([
      'auto',
      'edit',
      'add-feature',
      'refactor',
      'fix-violation',
      'investigate-dependency',
    ]);
    if (options.task !== undefined && !validTasks.has(options.task))
      throw new Error(
        'task must be one of auto, edit, add-feature, refactor, fix-violation, investigate-dependency',
      );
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
    const snapshot = await runWithProgress(
      command,
      options,
      (onProgress) => runSession(directory, { onProgress }),
      'Retrieving task context',
    );
    const report = snapshot.report;
    const includeTestsExplicit =
      command.getOptionValueSource('tests') === 'cli'
        ? options.tests
        : undefined;
    const bundle = buildContext(
      report,
      {
        root: report.analysis.root,
        query,
        ...(options.profile
          ? { profile: options.profile as 'compact' | 'standard' | 'detailed' }
          : {}),
        ...(options.task
          ? {
              taskKind: options.task as
                | 'auto'
                | 'edit'
                | 'add-feature'
                | 'refactor'
                | 'fix-violation'
                | 'investigate-dependency',
            }
          : {}),
        ...(includeTestsExplicit !== undefined
          ? { includeTests: includeTestsExplicit }
          : {}),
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
        console.log(
          formatHumanReport('Task Context', [
            {
              title: 'Summary',
              rows: [
                ['Task', query],
                ...(bundle.profile
                  ? ([['Profile', bundle.profile]] as const)
                  : []),
                ...(bundle.taskKind
                  ? ([['Task kind', bundle.taskKind]] as const)
                  : []),
                ['Files selected', bundle.files.length],
                [
                  'Token estimate',
                  `~${bundle.tokenEstimate.estimatedTokens} / ${bundle.tokenEstimate.budgetTokens} (chars/4 heuristic; ${bundle.tokenEstimate.bytes} B)`,
                ],
                ['Truncated', bundle.truncated ? 'yes' : 'no'],
              ],
            },
            {
              title: 'Selected Files',
              lines: bundle.files.map((file) => {
                const score =
                  file.score !== undefined ? ` (${file.score})` : '';
                const reason = file.relevanceReason
                  ? `: ${file.relevanceReason}`
                  : '';
                return `${file.file}${score}${reason}`;
              }),
            },
            {
              title: 'Boundary Constraints',
              lines: bundle.boundaryConstraints,
            },
            {
              title: 'Analysis',
              rows: [
                ['Mode', snapshot.execution.analysisMode],
                ['Cache', formatCacheLine(snapshot.persistentCache)],
              ],
            },
          ]),
        );
        for (const limitation of bundle.limitations)
          console.error(`Note: ${limitation}`);
      },
    );
  },
);

withProgressOption(
  program
    .command('suggest-location')
    .description('Suggest candidate paths from existing architecture and files')
    .argument('[directory]', 'workspace directory', '.')
    .requiredOption('--package <path>', 'workspace-relative package path, or .')
    .requiredOption('--module <name>', 'configured module name')
    .requiredOption('--entity-type <type>', 'entity type, such as service')
    .requiredOption('--name <name>', 'proposed safe filename')
    .option('--json', 'output structured JSON'),
).action(
  async (
    directory: string,
    options: {
      package: string;
      module: string;
      entityType: string;
      name: string;
      json?: boolean;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const adapters = adapterRegistry();
    const rules = ruleRegistry(adapters);
    const report = await runWithProgress(
      command,
      options,
      (onProgress) =>
        checkWorkspace(path.resolve(directory), {
          adapterRegistry: adapters,
          ruleRegistry: rules,
          onProgress,
        }),
      'Analyzing candidate locations',
    );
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
      console.log(
        formatHumanReport('Suggested File Locations', [
          {
            title: 'Candidates',
            lines: result.suggestions.map(
              (suggestion) =>
                `${suggestion.file} (${suggestion.confidence}): ${suggestion.evidence.map((item) => item.detail).join('; ')}`,
            ),
          },
        ]),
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
    formatHumanReport(label, [
      {
        title: 'Index',
        rows: [
          ['Files', payload.metrics.files],
          ['Dependencies', payload.metrics.dependencies],
          ['Symbols', payload.metrics.symbols],
          ['Generation', payload.analysisGeneration ?? 'unverified'],
        ],
      },
      {
        title: 'Cache',
        rows: [
          ['Summary', formatCacheLine(payload.cache)],
          ...(payload.cache.reusedRecords.length > 0
            ? [
                [
                  'Reused records',
                  payload.cache.reusedRecords.join(', '),
                ] as const,
              ]
            : []),
          ...(payload.cache.invalidatedRecords.length > 0
            ? [
                [
                  'Invalidated records',
                  payload.cache.invalidatedRecords.join(', '),
                ] as const,
              ]
            : []),
          ...(payload.cache.recomputedRecords.length > 0
            ? [
                [
                  'Recomputed records',
                  payload.cache.recomputedRecords.join(', '),
                ] as const,
              ]
            : []),
        ],
        lines: payload.cache.fallbackReasons.map((reason) => `Note: ${reason}`),
      },
    ]),
  );
}

const indexCommand = withProgressOption(
  program
    .command('index')
    .description('Build, inspect, or rebuild the persistent workspace index')
    .argument('[directory]', 'workspace directory', '.')
    .option('--json', 'output structured JSON')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--preset <preset>', 'explicitly apply an architecture preset'),
).action(
  async (
    directory: string,
    options: {
      json?: boolean;
      config?: string;
      preset?: string;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const preset = parsePresetOption(options.preset);
    const snapshot = await runWithProgress(
      command,
      options,
      (onProgress) =>
        runSession(directory, {
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
          onProgress,
        }),
      'Indexing workspace',
    );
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
  progress?: boolean;
}): {
  json?: boolean;
  config?: string;
  preset?: string;
  progress?: boolean;
} {
  const parent = indexCommand.opts<{
    json?: boolean;
    config?: string;
    preset?: string;
    progress?: boolean;
  }>();
  return {
    json: options.json ?? parent.json,
    config: options.config ?? parent.config,
    preset: options.preset ?? parent.preset,
    progress:
      options.progress === false || parent.progress === false
        ? false
        : undefined,
  };
}

withProgressOption(
  indexCommand
    .command('rebuild')
    .description(
      'Safely clear cache and rebuild the workspace index from scratch',
    )
    .argument('[directory]', 'workspace directory', '.')
    .option('--json', 'output structured JSON')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--preset <preset>', 'explicitly apply an architecture preset'),
).action(
  async (
    directory: string,
    rawOptions: {
      json?: boolean;
      config?: string;
      preset?: string;
      progress?: boolean;
    },
    command: Command,
  ) => {
    const options = mergeIndexOptions(rawOptions);
    const preset = parsePresetOption(options.preset);
    const resolvedDir = path.resolve(directory);
    await clearAnalysisCache(resolvedDir);
    const snapshot = await runWithProgress(
      command,
      options,
      (onProgress) =>
        runSession(resolvedDir, {
          ...(options.config ? { configFile: options.config } : {}),
          ...(preset ? { preset } : {}),
          forceFullRebuild: true,
          onProgress,
        }),
      'Rebuilding workspace index',
    );
    if (snapshot.persistentCache.status === 'unsafe') {
      process.exitCode = 2;
    }
    const payload = buildIndexPayload(snapshot);
    output(payload, options.json, () => {
      printIndexHuman('Index rebuilt', payload);
    });
  },
);

withProgressOption(
  indexCommand
    .command('status')
    .description(
      'Inspect persistent index status and input freshness without rebuilding',
    )
    .argument('[directory]', 'workspace directory', '.')
    .option('--json', 'output structured JSON')
    .option('--config <path>', 'path to configuration file relative to root')
    .option('--preset <preset>', 'explicitly apply an architecture preset'),
).action(
  async (
    directory: string,
    rawOptions: {
      json?: boolean;
      config?: string;
      preset?: string;
      progress?: boolean;
    },
  ) => {
    const options = mergeIndexOptions(rawOptions);
    const preset = parsePresetOption(options.preset);
    const adapters = adapterRegistry();
    const rules = ruleRegistry(adapters);
    const report = await inspectPersistentCacheStatus(path.resolve(directory), {
      adapterRegistry: adapters,
      ruleRegistry: rules,
      ...(options.config ? { configFile: options.config } : {}),
      ...(preset ? { preset } : {}),
    });
    if (report.status === 'unsafe') {
      process.exitCode = 2;
    }
    output(report, options.json, () => {
      console.log(
        formatHumanReport('Index Status', [
          {
            title: 'Status',
            lines: [
              `Index status: ${report.status} (hit=${report.hit}, compatible=${report.compatible}, size=${report.cacheSizeBytes}B, generation=${report.analysisGeneration ?? 'none'})`,
            ],
            rows: [['Trust model', report.trustModel]],
          },
          {
            title: 'Records',
            rows: [
              ...(report.reusedRecords.length > 0
                ? [['Reusable', report.reusedRecords.join(', ')] as const]
                : []),
              ...(report.invalidatedRecords.length > 0
                ? [
                    [
                      'Invalidated',
                      report.invalidatedRecords.join(', '),
                    ] as const,
                  ]
                : []),
              ...(report.recomputedRecords.length > 0
                ? [['Recomputed', report.recomputedRecords.join(', ')] as const]
                : []),
            ],
            lines: report.fallbackReasons.map((reason) => `Note: ${reason}`),
          },
        ]),
      );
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
          formatHumanReport('Cache Status', [
            {
              title: 'Cache',
              lines: [
                `Cache (${report.cacheDirectory}): exists=${report.exists}, status=${report.status}, hit=${report.hit}, compatible=${report.compatible}, size=${report.cacheSizeBytes}B, generations=${report.generationCount}`,
              ],
              rows: [
                [
                  'Versions',
                  `schema=${report.cacheSchemaVersion}, analyzer=${report.analyzerVersion}, typescript=${report.typescriptVersion}, graphSchema=${report.graphSchemaVersion}`,
                ],
                ['Trust model', report.trustModel],
              ],
            },
            ...(report.fallbackReasons.length > 0
              ? [
                  {
                    title: 'Notes',
                    lines: report.fallbackReasons,
                  },
                ]
              : []),
          ]),
        );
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
      console.log(
        formatHumanReport('Cache Clear', [
          {
            title: 'Result',
            rows: [
              ['Directory', result.cacheDirectory],
              [
                'Status',
                result.existed
                  ? `cleared ${result.removedFiles} file(s)`
                  : 'already absent',
              ],
              ['Removed bytes', result.removedBytes],
              ['Preserved', result.preserved.join(', ') || 'none'],
            ],
          },
        ]),
      );
    });
  });

program
  .command('mcp')
  .description('Model Context Protocol integration')
  .command('serve')
  .argument('[directory]', 'workspace directory', '.')
  .option(
    '--tool-profile <profile>',
    'MCP tool surface profile: all (21 tools) or core (11 essential tools)',
    'all',
  )
  .description('Serve read-only MCP over stdio')
  .action(async (directory: string, options: { toolProfile?: string }) => {
    const profile = options.toolProfile ?? 'all';
    if (profile !== 'all' && profile !== 'core')
      throw new Error('tool-profile must be all or core');
    const { serveMcpStdio } = await import('@archweave/mcp');
    await serveMcpStdio(path.resolve(directory), { toolProfile: profile });
  });

program.parseAsync().catch((error: unknown) => {
  if (error instanceof CommanderError) {
    process.exitCode = error.exitCode === 0 ? 0 : 2;
    return;
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
