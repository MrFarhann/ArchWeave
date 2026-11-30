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
): AnalysisSessionSnapshot {
  const copy = structuredClone(snapshot);
  if (copy.inputManifest) {
    for (const input of copy.inputManifest.inputs) {
      Object.freeze(input.owners);
      Object.freeze(input);
    }
    Object.freeze(copy.inputManifest.inputs);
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
function fingerprint(root: string): string | undefined {
  const hash = createHash('sha256');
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
    return hash.digest('hex');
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
  #fingerprint?: string;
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

  /** Full refresh; concurrent callers share the same in-flight analysis. */
  refresh(): Promise<AnalysisSessionSnapshot> {
    if (this.#inFlight) return this.#inFlight.then(copySnapshot);
    const before = fingerprint(this.root);
    const tracker = new InputTracker(this.root);
    const work = (async () => {
      try {
        const report = await checkWorkspace(this.root, this.#options, tracker);
        const after = fingerprint(this.root);
        const verified =
          this.#registriesAreStable &&
          before !== undefined &&
          before === after &&
          tracker.verify();
        const inventory =
          verified && after ? tracker.manifest('', after) : undefined;
        const inputManifest = inventory
          ? {
              ...inventory,
              analysisGeneration: createHash('sha256')
                .update(JSON.stringify({ report, inventory }))
                .digest('hex'),
            }
          : undefined;
        const snapshot: AnalysisSessionSnapshot = {
          report,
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
        return snapshot;
      } catch (error) {
        this.#snapshot = undefined;
        this.#fingerprint = undefined;
        this.#tracker = undefined;
        throw error;
      }
    })();
    this.#inFlight = work;
    const clearInFlight = () => {
      if (this.#inFlight === work) this.#inFlight = undefined;
    };
    void work.then(clearInFlight, clearInFlight);
    return work.then(copySnapshot);
  }

  /** Verify cached inputs; a changed or unverifiable cache triggers a full scan. */
  async getSnapshot(): Promise<AnalysisSessionSnapshot> {
    if (this.#inFlight) return this.#inFlight.then(copySnapshot);
    if (this.#snapshot && this.#fingerprint) {
      const current = fingerprint(this.root);
      if (
        current !== undefined &&
        current === this.#fingerprint &&
        this.#tracker?.verify()
      ) {
        return copySnapshot({ ...this.#snapshot, freshness: 'fresh' });
      }
    }
    return this.refresh();
  }
}
