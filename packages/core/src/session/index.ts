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

export interface AnalysisSessionSnapshot {
  readonly report: WorkspaceCheckReport;
  /** Freshness is verified at a point in time, not a filesystem lock. */
  readonly freshness: 'freshly-analyzed' | 'fresh' | 'not-verified';
  readonly analyzedAt: string;
  readonly complete: boolean;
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
  return structuredClone(snapshot);
}

// These limits deliberately fail closed. Verification is not a source cache and
// retains only a digest; it never stores file contents.
const MAX_ENTRIES = 100_000;
const MAX_DEPTH = 64;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const ignored = new Set(['.git', '.hg', '.svn']);
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Digest a conservative superset of inputs. Directory entries are included even
 * when their files are not read, so additions, deletions and renames invalidate.
 * Contained symlink targets must also be covered by the walk; external targets
 * are excluded by the compiler's containment checks.
 */
function fingerprint(root: string): string | undefined {
  const hash = createHash('sha256');
  let entriesSeen = 0;
  let totalBytes = 0;
  try {
    function visit(directory: string, relative: string, depth: number): void {
      if (depth > MAX_DEPTH) throw new Error('fingerprint depth limit');
      const before = lstatSync(directory);
      const entries = readdirSync(directory, { withFileTypes: true }).sort(
        (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
      for (const entry of entries) {
        if (++entriesSeen > MAX_ENTRIES)
          throw new Error('fingerprint entry limit');
        if (isSensitiveComponent(entry.name) || ignored.has(entry.name))
          continue;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        const info = lstatSync(absolute);
        if (info.isSymbolicLink()) {
          let target: string;
          try {
            target = realpathSync.native(absolute);
          } catch {
            // A broken or inaccessible link might become readable later.
            throw new Error('symlink cannot be verified');
          }
          const targetRel = path.relative(root, target);
          hash.update(JSON.stringify([rel, 'link', targetRel]));
          if (
            targetRel === '..' ||
            targetRel.startsWith(`..${path.sep}`) ||
            path.isAbsolute(targetRel)
          )
            continue;
          if (
            targetRel
              .split(path.sep)
              .some((part) => ignored.has(part) || isSensitiveComponent(part))
          ) {
            throw new Error('symlink points to excluded input');
          }
          continue;
        }
        hash.update(
          JSON.stringify([
            rel,
            info.isDirectory() ? 'd' : info.isFile() ? 'f' : 'other',
          ]),
        );
        if (info.isDirectory()) {
          visit(absolute, rel, depth + 1);
        } else if (info.isFile()) {
          // Any filename may be supplied as an explicit config, baseline or
          // TypeScript extends target. Do not guess from its extension.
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
    const work = (async () => {
      try {
        const report = await checkWorkspace(this.root, this.#options);
        const after = fingerprint(this.root);
        const verified =
          this.#registriesAreStable && before !== undefined && before === after;
        const snapshot: AnalysisSessionSnapshot = {
          report,
          analyzedAt: new Date().toISOString(),
          freshness: verified ? 'freshly-analyzed' : 'not-verified',
          complete: !report.analysis.diagnostics.some(
            (diagnostic) => diagnostic.category === 'incomplete',
          ),
        };
        this.#snapshot = snapshot;
        this.#fingerprint = verified ? after : undefined;
        return snapshot;
      } catch (error) {
        this.#snapshot = undefined;
        this.#fingerprint = undefined;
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
      if (current !== undefined && current === this.#fingerprint) {
        return copySnapshot({ ...this.#snapshot, freshness: 'fresh' });
      }
    }
    return this.refresh();
  }
}
