import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import {
  checkWorkspace,
  type CheckWorkspaceOptions,
  type WorkspaceCheckReport,
} from '../analysis-service.js';
import { isSensitiveComponent } from '../discovery/source-files.js';
import { InputTracker, type AnalysisInputManifest } from '../input-tracking.js';
import { planInvalidation } from '../indexing/index.js';
import type { TimingCollector } from '../performance.js';
import {
  CompilerSourceCache,
  isSafeModuleText,
} from '../parser/source-cache.js';
export type {
  AnalysisInput,
  AnalysisInputManifest,
} from '../input-tracking.js';

export interface AnalysisSessionSnapshot {
  readonly report: WorkspaceCheckReport;
  /** Freshness is verified at a point in time, not a filesystem lock. */
  readonly freshness: 'freshly-analyzed' | 'fresh' | 'not-verified';
  readonly analyzedAt: string;
  readonly complete: boolean;
  /** Available only when this generation passed point-in-time verification. */
  readonly inputManifest?: AnalysisInputManifest;
  readonly execution: AnalysisExecution;
}

/** Bounded summary that contains no references to cached report objects. */
export interface AnalysisSessionOverview {
  readonly freshness: AnalysisSessionSnapshot['freshness'];
  readonly analyzedAt: string;
  readonly complete: boolean;
  readonly execution: AnalysisExecution;
  readonly root: string;
  readonly files: number;
  readonly symbols: number;
  readonly dependencies: number;
  readonly packages: number;
  readonly violations: WorkspaceCheckReport['check']['summary'];
  readonly diagnostics: number;
}

/** Counts refer to discovered source files, not compiler-host invocations. */
export interface AnalysisExecution {
  readonly analysisMode: 'full' | 'incremental' | 'reused';
  readonly totalFiles: number;
  readonly reusedFiles: number;
  readonly reparsedFiles: number;
  readonly reanalyzedFiles: number;
  /** Eligible previous programs supplied to TypeScript, not internal reuse counts. */
  readonly programReuseAttempts: number;
  readonly invalidatedFiles: number;
  readonly fallbackReasons: readonly string[];
  readonly analysisGeneration: string | null;
}

export interface AnalysisSessionOptions {
  /** Caller attests that supplied registries, their callbacks, and their inputs are stable for the lifetime of this session. */
  readonly registriesAreStable?: boolean;
}

// Reports are mutable public data. Never hand out the private cached object:
// callers may otherwise change a later result while its filesystem digest still
// matches. Cloning per caller also isolates simultaneous refresh consumers.
function copySnapshot(
  snapshot: AnalysisSessionSnapshot,
  timings?: TimingCollector,
): AnalysisSessionSnapshot {
  const copy = timings
    ? timings.measure('reportCloning', () => structuredClone(snapshot))
    : structuredClone(snapshot);
  if (copy.inputManifest) {
    for (const input of copy.inputManifest.inputs) {
      Object.freeze(input.owners);
      Object.freeze(input);
    }
    Object.freeze(copy.inputManifest.inputs);
    Object.freeze(copy.inputManifest.discoveredFiles);
    Object.freeze(copy.inputManifest.capabilities);
    Object.freeze(copy.inputManifest.limitations);
    Object.freeze(copy.inputManifest);
  }
  return copy;
}

// These limits deliberately fail closed. Verification is not a source cache and
// retains only a digest; it never stores file contents.
const MAX_ENTRIES = 100_000;
const MAX_DEPTH = 64;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const ignored = new Set([
  '.git',
  '.hg',
  '.svn',
  '.archweave',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
]);
const relevant = /\.(?:[cm]?[jt]sx?|vue)$/i;
const relevantNames = new Set([
  '.gitignore',
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'tsconfig.build.json',
  'jsconfig.json',
  'angular.json',
  'nest-cli.json',
  'archweave.config.json',
]);
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** Digest source-discovery inputs. Compiler probes are tracked separately. */
interface DiscoveryFingerprint {
  digest: string;
  entries: Map<string, string>;
  changedText: Map<string, string>;
}

function fingerprint(
  root: string,
  previous?: DiscoveryFingerprint,
): DiscoveryFingerprint | undefined {
  const hash = createHash('sha256');
  const inventory = new Map<string, string>();
  const changedText = new Map<string, string>();
  let entriesSeen = 0;
  let totalBytes = 0;
  try {
    function visit(directory: string, relative: string, depth: number): void {
      if (depth > MAX_DEPTH) throw new Error('fingerprint depth limit');
      const before = lstatSync(directory);
      if (!before.isDirectory() || before.isSymbolicLink())
        throw new Error('discovery directory changed');
      const entries = readdirSync(directory, { withFileTypes: true }).sort(
        (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
      entriesSeen += entries.length;
      if (entriesSeen > MAX_ENTRIES) throw new Error('fingerprint entry limit');
      // Count every entry against the discovery safety limit, but only hash
      // relevant entries below. An unrelated asset does not change discovery
      // results unless the resource limit is exceeded, in which case this
      // fingerprint fails closed instead of reusing the cached report.
      for (const entry of entries) {
        if (
          isSensitiveComponent(entry.name) ||
          ignored.has(entry.name) ||
          entry.isSymbolicLink()
        )
          continue;
        if (
          !entry.isDirectory() &&
          !(
            entry.isFile() &&
            (relevant.test(entry.name) || relevantNames.has(entry.name))
          )
        )
          continue;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        const info = lstatSync(absolute);
        if (info.isSymbolicLink())
          throw new Error('entry changed during verification');
        hash.update(
          JSON.stringify([
            rel,
            info.isDirectory() ? 'd' : info.isFile() ? 'f' : 'other',
          ]),
        );
        if (info.isDirectory()) {
          inventory.set(rel, 'directory');
          visit(absolute, rel, depth + 1);
        } else if (info.isFile()) {
          const oversized = info.size > MAX_FILE_BYTES;
          // Discovery and the compiler limit inputs to 2 MiB, workspace
          // manifests/configs to 2 MiB, project config to 64 KiB and baselines
          // to 4 MiB. Oversized contents cannot affect those readers; track
          // identity/metadata so shrinking into the readable range invalidates.
          // This bound must be revisited if any analysis reader's limit grows.
          totalBytes += oversized ? 0 : info.size;
          if (totalBytes > MAX_TOTAL_BYTES)
            throw new Error('fingerprint byte limit');
          const fd = openSync(
            absolute,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
          );
          let contents: Buffer;
          try {
            const opened = fstatSync(fd);
            if (
              !opened.isFile() ||
              opened.size !== info.size ||
              opened.ino !== info.ino ||
              opened.dev !== info.dev
            )
              throw new Error('file replaced during verification');
            if (oversized) {
              contents = Buffer.alloc(0);
            } else {
              const buffer = Buffer.alloc(info.size + 1);
              let read = 0;
              while (read < buffer.length) {
                const count = readSync(
                  fd,
                  buffer,
                  read,
                  buffer.length - read,
                  null,
                );
                if (!count) break;
                read += count;
              }
              contents = buffer.subarray(0, read);
            }
            const after = fstatSync(fd);
            if (
              info.size !== after.size ||
              info.mtimeMs !== after.mtimeMs ||
              info.ctimeMs !== after.ctimeMs ||
              (!oversized && contents.length !== info.size)
            ) {
              throw new Error('file changed during verification');
            }
          } finally {
            closeSync(fd);
          }
          hash.update(
            JSON.stringify([
              info.size,
              info.mtimeMs,
              info.ctimeMs,
              info.dev,
              info.ino,
              oversized,
            ]),
          );
          hash.update(contents);
          const fileDigest = createHash('sha256')
            .update(
              JSON.stringify([
                info.size,
                info.mtimeMs,
                info.ctimeMs,
                info.dev,
                info.ino,
                oversized,
              ]),
            )
            .update(contents)
            .digest('hex');
          inventory.set(rel, fileDigest);
          if (
            previous &&
            previous.entries.get(rel) !== fileDigest &&
            relevant.test(rel) &&
            !oversized
          )
            changedText.set(rel, contents.toString('utf8'));
        }
      }
      const after = lstatSync(directory);
      if (
        !after.isDirectory() ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      ) {
        throw new Error('directory changed during verification');
      }
    }
    visit(root, '', 0);
    return { digest: hash.digest('hex'), entries: inventory, changedText };
  } catch {
    return undefined;
  }
}

/** A caller-owned, read-only workspace session; refresh is a full scan. */
export class AnalysisSession {
  readonly root: string;
  readonly #options: CheckWorkspaceOptions;
  readonly #registriesAreStable: boolean;
  #snapshot?: AnalysisSessionSnapshot;
  #fingerprint?: DiscoveryFingerprint;
  #sourceCache?: CompilerSourceCache;
  #tracker?: InputTracker;
  #inFlight?: Promise<AnalysisSessionSnapshot>;

  constructor(
    root: string,
    options: CheckWorkspaceOptions = {},
    sessionOptions: AnalysisSessionOptions = {},
  ) {
    this.root = realpathSync.native(root);
    this.#options = { ...options };
    this.#registriesAreStable =
      (!options.adapterRegistry && !options.ruleRegistry) ||
      sessionOptions.registriesAreStable === true;
  }

  /** Refresh changed inputs; concurrent callers share one generation. */
  refresh(): Promise<AnalysisSessionSnapshot> {
    return this.refreshWithFingerprint().then((snapshot) =>
      copySnapshot(snapshot, this.#options.timings),
    );
  }

  private refreshWithFingerprint(
    sampled?: DiscoveryFingerprint,
  ): Promise<AnalysisSessionSnapshot> {
    const timings = this.#options.timings;
    if (this.#inFlight) return this.#inFlight;
    const sample = () => fingerprint(this.root, this.#fingerprint);
    const before =
      sampled ??
      (timings ? timings.measure('discoveryFingerprint', sample) : sample());
    const tracker = new InputTracker(this.root);
    // The bracketed discovery fingerprints cover all discovery candidates.
    // The tracker separately records compiler/config reads and probes; eagerly
    // reading every discovery file here duplicated that work without adding a
    // verification boundary. Discovery entries still participate in planning.
    const previous = this.#snapshot;
    const previousFingerprint = this.#fingerprint;
    const resample = () => this.#tracker?.resample();
    const observed = timings
      ? timings.measure('inputResampling', resample)
      : resample();
    const verify = (input: InputTracker) =>
      timings
        ? timings.measure('trackedInputVerification', () => input.verify())
        : input.verify();
    let plan: ReturnType<typeof planInvalidation> | undefined;
    const fallbackReasons: string[] = [];
    if (
      previous &&
      previousFingerprint &&
      before &&
      observed &&
      verify(observed) &&
      previous.inputManifest
    ) {
      const currentManifest = observed.manifest('', before.digest);
      const combine = (
        discovery: DiscoveryFingerprint,
        manifest: AnalysisInputManifest,
      ) => {
        const entries = new Map<string, string | null>(discovery.entries);
        for (const input of manifest.inputs) {
          const tracked = JSON.stringify([
            input.kind,
            input.state,
            input.fingerprint,
          ]);
          entries.set(
            input.path,
            JSON.stringify([entries.get(input.path) ?? null, tracked]),
          );
        }
        return [...entries].map(([file, digest]) => ({ path: file, digest }));
      };
      const dependencies = [
        ...previous.report.analysis.edges.flatMap((edge) =>
          edge.to ? [{ from: edge.from, to: edge.to }] : [],
        ),
        ...previous.inputManifest.inputs.flatMap((input) =>
          input.owners.map((owner) => ({ from: owner, to: input.path })),
        ),
      ];
      // This inventory is used only to decide whether parsed syntax can be reused.
      // It does not assert completeness of semantic dependencies: every checker,
      // reference, graph and rule is recomputed for the current generation.
      plan = planInvalidation({
        previous: combine(previousFingerprint, previous.inputManifest),
        current: combine(before, currentManifest),
        dependencies,
        complete: true,
      });
      if (plan.added.length || plan.removed.length)
        fallbackReasons.push('Input added, deleted, or renamed');
      const known = new Set(previous.report.analysis.files);
      if (plan.changed.some((file) => !known.has(file)))
        fallbackReasons.push(
          'Configuration, resolution probe, or other non-source input changed',
        );
      if (
        plan.changed.some(
          (file) =>
            known.has(file) &&
            (!this.#sourceCache?.isSafeModule(path.join(this.root, file)) ||
              !isSafeModuleText(file, before.changedText.get(file) ?? '')),
        )
      )
        fallbackReasons.push('Global or unsupported source change');
      if (!plan.changed.length)
        fallbackReasons.push('No supported source modification identified');
    } else if (previous) {
      fallbackReasons.push(
        'Previous generation or current inputs could not be verified',
      );
    }
    const incremental =
      !!plan && fallbackReasons.length === 0 && !!this.#sourceCache;
    const sourceCache = new CompilerSourceCache(
      incremental ? this.#sourceCache : undefined,
    );
    const work = (async () => {
      try {
        const report = await checkWorkspace(
          this.root,
          this.#options,
          tracker,
          sourceCache,
        );
        const after = timings
          ? timings.measure('discoveryFingerprint', () =>
              fingerprint(this.root),
            )
          : fingerprint(this.root);
        const verified =
          this.#registriesAreStable &&
          before !== undefined &&
          after !== undefined &&
          before.digest === after.digest &&
          verify(tracker);
        const inventory =
          verified && after
            ? {
                ...tracker.manifest('', after.digest),
                discoveredFiles: [...report.analysis.files],
              }
            : undefined;
        const inputManifest = inventory
          ? {
              ...inventory,
              analysisGeneration: createHash('sha256')
                .update(
                  timings
                    ? timings.measure('reportSerialization', () =>
                        JSON.stringify({ report, inventory }),
                      )
                    : JSON.stringify({ report, inventory }),
                )
                .digest('hex'),
            }
          : undefined;
        const execution: AnalysisExecution = {
          analysisMode:
            incremental && sourceCache.reusedFiles > 0 ? 'incremental' : 'full',
          totalFiles: report.analysis.files.length,
          reusedFiles: sourceCache.reusedFiles,
          reparsedFiles: sourceCache.reparsedFiles,
          reanalyzedFiles: sourceCache.reanalyzedFiles,
          programReuseAttempts: sourceCache.programReuseAttempts,
          invalidatedFiles: plan
            ? plan.invalidated.filter(
                (file) =>
                  report.analysis.files.includes(file) ||
                  previous?.report.analysis.files.includes(file),
              ).length
            : report.analysis.files.length,
          fallbackReasons,
          analysisGeneration: inputManifest?.analysisGeneration ?? null,
        };
        const snapshot: AnalysisSessionSnapshot = {
          report,
          execution,
          analyzedAt: new Date().toISOString(),
          freshness: verified ? 'freshly-analyzed' : 'not-verified',
          complete: !report.analysis.diagnostics.some(
            (diagnostic) => diagnostic.category === 'incomplete',
          ),
          ...(inputManifest ? { inputManifest } : {}),
        };
        this.#snapshot = snapshot;
        this.#fingerprint = verified ? after : undefined;
        this.#tracker = verified ? tracker : undefined;
        this.#sourceCache = verified ? sourceCache : undefined;
        return snapshot;
      } catch (error) {
        this.#snapshot = undefined;
        this.#fingerprint = undefined;
        this.#tracker = undefined;
        this.#sourceCache = undefined;
        throw error;
      }
    })();
    this.#inFlight = work;
    const clearInFlight = () => {
      if (this.#inFlight === work) this.#inFlight = undefined;
    };
    void work.then(clearInFlight, clearInFlight);
    return work;
  }

  /** Verify cached inputs; a changed or unverifiable cache triggers a full scan. */
  async getSnapshot(): Promise<AnalysisSessionSnapshot> {
    return copySnapshot(
      await this.getInternalSnapshot(),
      this.#options.timings,
    );
  }

  /** Verify freshness and return only overview values, without exposing cached data. */
  async getOverview(): Promise<AnalysisSessionOverview> {
    const snapshot = await this.getInternalSnapshot();
    const { analysis, check } = snapshot.report;
    return {
      freshness: snapshot.freshness,
      analyzedAt: snapshot.analyzedAt,
      complete: snapshot.complete,
      execution: {
        ...snapshot.execution,
        fallbackReasons: [...snapshot.execution.fallbackReasons],
      },
      root: analysis.root,
      files: analysis.files.length,
      symbols: analysis.symbols.length,
      dependencies: analysis.edges.length,
      packages: analysis.workspace.packages.length,
      violations: {
        ...check.summary,
        passed: snapshot.complete && check.summary.passed,
      },
      diagnostics: analysis.diagnostics.length,
    };
  }

  private async getInternalSnapshot(): Promise<AnalysisSessionSnapshot> {
    const timings = this.#options.timings;
    if (this.#inFlight) return this.#inFlight;
    if (this.#snapshot && this.#fingerprint) {
      const tracker = this.#tracker;
      const sample = () => fingerprint(this.root, this.#fingerprint);
      const current = timings
        ? timings.measure('discoveryFingerprint', sample)
        : sample();
      if (
        current !== undefined &&
        current.digest === this.#fingerprint.digest &&
        tracker &&
        (timings
          ? timings.measure('trackedInputVerification', () => tracker.verify())
          : tracker.verify())
      ) {
        return {
          ...this.#snapshot,
          freshness: 'fresh',
          execution: {
            ...this.#snapshot.execution,
            analysisMode: 'reused',
            reusedFiles: 0,
            reparsedFiles: 0,
            reanalyzedFiles: 0,
            programReuseAttempts: 0,
            invalidatedFiles: 0,
            fallbackReasons: [],
          },
        };
      }
      // This is already the pre-analysis discovery sample. The post-analysis
      // sample and tracked-input verification remain mandatory in refresh.
      if (current) return this.refreshWithFingerprint(current);
    }
    return this.refreshWithFingerprint();
  }
}
