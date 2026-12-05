import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  checkWorkspace,
  type CheckWorkspaceOptions,
  type WorkspaceCheckReport,
} from '../analysis-service.js';
import type { PersistentCacheReport } from '../cache/index.js';
import type { PostModificationValidationReport } from '../contracts/index.js';
import { isSensitiveComponent } from '../discovery/source-files.js';
import { DirectedGraph, type GraphPath } from '../graph/index.js';
import { AnalysisSession, type AnalysisExecution } from '../session/index.js';

export type ChangeMode = 'changed' | 'staged' | 'base';
export interface ChangedFile {
  readonly path: string;
  readonly status: string;
  readonly previousPath?: string;
}
export interface ChangeValidationOptions extends CheckWorkspaceOptions {
  readonly mode?: ChangeMode;
  readonly baseRef?: string;
  readonly maxDepth?: number;
  /** Trusted, previously obtained in-process analysis snapshot; never marks current acceptance. */
  readonly existingReport?: WorkspaceCheckReport;
  /** Use persistent cache-backed AnalysisSession for current working-tree validation. */
  readonly useSessionCache?: boolean;
  readonly registriesAreStable?: boolean;
}
export interface ChangedWorkspaceValidation
  extends Omit<
    PostModificationValidationReport,
    'introducedViolations' | 'accepted'
  > {
  readonly mode: ChangeMode;
  readonly baseCommit?: string;
  readonly changes: readonly ChangedFile[];
  readonly affectedDependents: readonly {
    readonly changedFile: string;
    readonly file: string;
    readonly path: GraphPath;
  }[];
  /** Current findings associated with changed or statically affected files, not necessarily new. */
  readonly violationsAffectingChanges: readonly {
    readonly reason: 'changed-file' | 'static-dependent';
    readonly relatedChangedFiles: readonly string[];
    readonly violation: WorkspaceCheckReport['check']['violations'][number];
  }[];
  readonly introducedViolations:
    | PostModificationValidationReport['introducedViolations']
    | null;
  readonly introducedComparison: 'baseline' | 'unavailable';
  readonly accepted: boolean | null;
  readonly analysisComplete: boolean;
  /** Whether every selected change has a current, non-redacted file node and no rename/copy source. */
  readonly changesFullyAssessed: boolean;
  readonly analysisFreshness: 'current-scan' | 'session-snapshot';
  readonly redactedChanges: number;
  /** Gitlink entries are detected from the index without inspecting submodule content. */
  readonly submodulesPresent: boolean;
  readonly limitations: readonly string[];
  readonly report: WorkspaceCheckReport;
  readonly execution?: AnalysisExecution;
  readonly persistentCache?: PersistentCacheReport;
}

const runFile = promisify(execFile);
const MAX_CHANGES = 1000;
function safePath(value: string): string {
  if (
    !value ||
    value.includes('\\') ||
    path.posix.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('Git returned an unsafe workspace path');
  return value;
}
function isSensitivePath(value: string): boolean {
  return value.split('/').some(isSensitiveComponent);
}
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith('GIT_'),
    ),
  );
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}
async function git(root: string, args: readonly string[]): Promise<string> {
  try {
    const result = await runFile(
      'git',
      [
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        ...args,
      ],
      {
        cwd: root,
        env: gitEnv(),
        encoding: 'buffer',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 30000,
        windowsHide: true,
      },
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
  } catch {
    throw new Error(
      'Git command failed; verify Git availability, repository state, and the selected reference',
    );
  }
}
function statusChanges(data: string): ChangedFile[] {
  const records = data.split('\0');
  const changes: ChangedFile[] = [];
  for (let i = 0; i < records.length; i++) {
    const item = records[i];
    if (!item) continue;
    if (item.length < 4 || item[2] !== ' ')
      throw new Error('Malformed Git status output');
    const status = item.slice(0, 2);
    const file = safePath(item.slice(3));
    const previousPath = /[RC]/.test(status)
      ? safePath(records[++i] ?? '')
      : undefined;
    changes.push({
      path: file,
      status,
      ...(previousPath ? { previousPath } : {}),
    });
  }
  return changes;
}
function diffChanges(data: string): ChangedFile[] {
  const records = data.split('\0');
  const changes: ChangedFile[] = [];
  for (let i = 0; i < records.length; ) {
    const status = records[i++];
    if (!status) continue;
    if (!/^[ACDMRTUXB][0-9]*$/.test(status))
      throw new Error('Malformed Git diff output');
    const first = safePath(records[i++] ?? '');
    if (status.startsWith('R') || status.startsWith('C')) {
      const next = safePath(records[i++] ?? '');
      changes.push({ path: next, status, previousPath: first });
    } else changes.push({ path: first, status });
  }
  return changes;
}
function validateRef(ref: string | undefined): string {
  if (
    !ref ||
    ref.length > 255 ||
    ref.startsWith('-') ||
    [...ref].some(
      (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127,
    )
  )
    throw new Error(
      'Base mode requires a valid non-option Git commit reference',
    );
  return ref;
}
/** Validate the current workspace; changed files come from Git but findings are a full current-tree check. */
export async function validateModifiedWorkspace(
  directory: string,
  options: ChangeValidationOptions = {},
): Promise<ChangedWorkspaceValidation> {
  const root = realpathSync.native(path.resolve(directory));
  const gitRoot = realpathSync.native(
    (await git(root, ['rev-parse', '--show-toplevel'])).trim(),
  );
  if (gitRoot !== root)
    throw new Error('Workspace root must be the Git repository root');
  const mode = options.mode ?? 'changed';
  if (!['changed', 'staged', 'base'].includes(mode))
    throw new Error('Unsupported Git change mode');
  const depth = options.maxDepth ?? 3;
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 100)
    throw new Error('maxDepth must be an integer from 0 to 100');
  // Read only the superproject index. Never recurse into or execute code from submodules.
  const submodulesPresent = (await git(root, ['ls-files', '--stage', '-z']))
    .split('\0')
    .some((entry) => entry.startsWith('160000 '));
  let baseCommit: string | undefined;
  let changes: ChangedFile[];
  if (mode === 'changed') {
    changes = statusChanges(
      await git(root, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
      ]),
    );
  } else {
    const args = [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=dirty',
      '--name-status',
      '-z',
      '--find-renames',
    ];
    if (mode === 'staged') args.push('--cached');
    else {
      const ref = validateRef(options.baseRef);
      baseCommit = (
        await git(root, [
          'rev-parse',
          '--verify',
          '--end-of-options',
          `${ref}^{commit}`,
        ])
      ).trim();
      if (!/^[a-f0-9]{40,64}$/i.test(baseCommit))
        throw new Error('Git returned an invalid base commit');
      args.push(baseCommit);
    }
    args.push('--');
    changes = diffChanges(await git(root, args));
    if (mode === 'base')
      changes.push(
        ...statusChanges(
          await git(root, [
            'status',
            '--porcelain=v1',
            '-z',
            '--untracked-files=all',
            '--ignore-submodules=dirty',
          ]),
        ).filter((item) => item.status === '??'),
      );
  }
  const redactedChanges = changes.filter(
    (change) =>
      isSensitivePath(change.path) ||
      (change.previousPath && isSensitivePath(change.previousPath)),
  ).length;
  changes = changes.filter(
    (change) =>
      !isSensitivePath(change.path) &&
      !(change.previousPath && isSensitivePath(change.previousPath)),
  );
  changes.sort(
    (a, b) =>
      a.path.localeCompare(b.path, 'en') ||
      a.status.localeCompare(b.status, 'en'),
  );
  if (changes.length > MAX_CHANGES)
    throw new Error(`Git change list exceeds ${MAX_CHANGES} files`);
  let report: WorkspaceCheckReport;
  let execution: AnalysisExecution | undefined;
  let persistentCache: PersistentCacheReport | undefined;
  if (options.existingReport) {
    report = options.existingReport;
  } else if (options.useSessionCache) {
    const session = new AnalysisSession(root, options, {
      registriesAreStable: options.registriesAreStable,
    });
    const snapshot = await session.getSnapshot();
    report = snapshot.report;
    execution = snapshot.execution;
    persistentCache = snapshot.persistentCache;
  } else {
    report = await checkWorkspace(root, options);
  }
  if (realpathSync.native(report.analysis.root) !== root)
    throw new Error('Analysis snapshot belongs to a different workspace');
  if (
    options.existingReport &&
    (options.useBaseline || options.baselineFile) &&
    !report.baselineComparison
  )
    throw new Error(
      'Session snapshot does not contain the requested baseline comparison; refresh it first',
    );
  const freshness = options.existingReport
    ? 'session-snapshot'
    : 'current-scan';
  const complete = !report.analysis.diagnostics.some(
    (diagnostic) => diagnostic.category === 'incomplete',
  );
  const graph = DirectedGraph.deserialize(report.graph);
  const nodes = new Map(
    graph
      .nodes()
      .filter((node) => node.kind === 'file')
      .map((node) => [node.key, node]),
  );
  const affected: ChangedWorkspaceValidation['affectedDependents'][number][] =
    [];
  const limitations = [
    'Git base selects changed paths only; no historical analysis is performed.',
    'Git selection determines paths only; findings always analyze current working-tree content, not the staged index or the selected commit.',
    'Impact includes only resolved static import and re-export paths in the current workspace.',
  ];
  if (redactedChanges)
    limitations.push(`${redactedChanges} sensitive change(s) were redacted.`);
  if (submodulesPresent)
    limitations.push(
      'Git submodule contents and dirty state are not inspected; acceptance is unavailable.',
    );
  if (freshness === 'session-snapshot')
    limitations.push(
      'Analysis and findings are from a prior session snapshot and may not reflect current files; refresh for current validation.',
    );
  if (mode === 'staged')
    limitations.push(
      'Staged content was not analyzed; acceptance for the staged snapshot is unavailable.',
    );
  let missingChanged = false;
  for (const change of changes) {
    const node = nodes.get(change.path);
    if (!node) {
      missingChanged = true;
      continue;
    }
    for (const dependency of graph.pathsTo(node.id, {
      maxDepth: depth,
      maxNodes: 10000,
      relationshipKinds: ['imports', 're-exports'],
    })) {
      const first = dependency.nodes[0];
      if (
        first.kind === 'file' &&
        !dependency.nodes.some(
          (node) => node.kind === 'file' && isSensitivePath(node.key),
        )
      )
        affected.push({
          changedFile: change.path,
          file: first.key,
          path: dependency,
        });
      if (affected.length > 10000)
        throw new Error('Affected dependent results exceed 10000 paths');
    }
  }
  if (missingChanged || changes.some((change) => change.previousPath))
    limitations.push(
      'Deleted, renamed-from, ignored, or otherwise undiscovered files have no current graph node; their dependents may be missing.',
    );
  const changesFullyAssessed =
    redactedChanges === 0 &&
    !submodulesPresent &&
    !missingChanged &&
    !changes.some((change) => change.previousPath);
  if (!changesFullyAssessed)
    limitations.push(
      'Not all selected changes can be assessed against the current graph; acceptance is unavailable unless known blocking findings already fail validation.',
    );
  if (!complete)
    limitations.push(
      'Source analysis is incomplete; findings and static impact are not conclusive.',
    );
  const baseline = report.baselineComparison;
  const baselineComparable =
    !!baseline &&
    baseline.compatibility.compatible &&
    baseline.analysisComplete &&
    complete;
  if (!baselineComparable)
    limitations.push(
      baseline
        ? 'Baseline comparison is incompatible or incomplete; newly introduced violations cannot be established.'
        : 'New violations are unavailable without a compatible architecture baseline; no historical comparison was performed.',
    );
  else
    limitations.push(
      'New violations are relative to the architecture baseline, not the selected Git commit.',
    );
  affected.sort(
    (a, b) =>
      a.changedFile.localeCompare(b.changedFile, 'en') ||
      a.file.localeCompare(b.file, 'en'),
  );
  const direct = new Set(changes.map((change) => change.path));
  const affectedBy = new Map<string, Set<string>>();
  for (const item of affected) {
    const related = affectedBy.get(item.file) ?? new Set<string>();
    related.add(item.changedFile);
    affectedBy.set(item.file, related);
  }
  const violationsAffectingChanges = report.check.violations.flatMap<
    ChangedWorkspaceValidation['violationsAffectingChanges'][number]
  >((violation) => {
    if (isSensitivePath(violation.file)) return [];
    if (direct.has(violation.file))
      return [
        {
          reason: 'changed-file' as const,
          relatedChangedFiles: [violation.file],
          violation,
        },
      ];
    const related = affectedBy.get(violation.file);
    return related
      ? [
          {
            reason: 'static-dependent' as const,
            relatedChangedFiles: [...related].sort(),
            violation,
          },
        ]
      : [];
  });
  return {
    root,
    mode,
    ...(baseCommit ? { baseCommit } : {}),
    changes,
    modifiedFiles: changes.map((item) => item.path),
    affectedDependents: affected,
    violationsAffectingChanges,
    summary: {
      ...report.check.summary,
      passed: report.check.summary.passed && complete,
    },
    introducedViolations: baselineComparable ? baseline.new : null,
    introducedComparison: baselineComparable ? 'baseline' : 'unavailable',
    accepted:
      baseline && !baselineComparable
        ? false
        : baselineComparable && !baseline.summary.passed
          ? false
          : freshness === 'session-snapshot' || mode === 'staged'
            ? null
            : !changesFullyAssessed
              ? null
              : baselineComparable
                ? baseline.summary.passed
                : null,
    analysisComplete: complete,
    changesFullyAssessed,
    analysisFreshness: freshness,
    redactedChanges,
    submodulesPresent,
    limitations,
    report,
    ...(execution ? { execution } : {}),
    ...(persistentCache ? { persistentCache } : {}),
  };
}
