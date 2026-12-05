import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs';
import path from 'node:path';
import {
  isSensitiveComponent,
  MAX_INPUT_BYTES,
  type DiscoverySnapshotEntry,
} from '../discovery/source-files.js';

// These limits deliberately fail closed. Verification is not a source cache and
// retains only bounded hashes; optional transient preloaded texts are bounded.
const MAX_ENTRIES = 100_000;
const MAX_DEPTH = 64;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PRELOAD_TEXT_BYTES = 64 * 1024 * 1024;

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

export interface WorkspaceFingerprintEntry extends DiscoverySnapshotEntry {
  readonly trackerDigest?: string;
}

/** Bounded single-pass workspace discovery & content digest sample. */
export interface DiscoveryFingerprint {
  readonly root: string;
  readonly digest: string;
  readonly entries: Map<string, string>;
  readonly changedText: Map<string, string>;
  readonly metadata: Map<string, WorkspaceFingerprintEntry>;
  readonly directories: string[];
  readonly gitignores: Map<string, { digest: string; text: string }>;
  /** Transiently holds verified UTF-8 text <= MAX_INPUT_BYTES during one analysis pass. */
  texts: Map<
    string,
    { actualPath: string; text: string; trackerDigest: string; size: number }
  >;
}

export function fingerprintWorkspace(
  root: string,
  previous?: DiscoveryFingerprint,
  options: { retainTexts?: boolean } = {},
): DiscoveryFingerprint | undefined {
  const hash = createHash('sha256');
  const inventory = new Map<string, string>();
  const changedText = new Map<string, string>();
  const metadata = new Map<string, WorkspaceFingerprintEntry>();
  const directories: string[] = [];
  const gitignores = new Map<string, { digest: string; text: string }>();
  const texts = new Map<
    string,
    { actualPath: string; text: string; trackerDigest: string; size: number }
  >();
  const retainTexts = options.retainTexts !== false;
  let entriesSeen = 0;
  let totalBytes = 0;
  let preloadBytes = 0;

  try {
    function visit(directory: string, relative: string, depth: number): void {
      if (depth > MAX_DEPTH) throw new Error('fingerprint depth limit');
      const before = lstatSync(directory);
      if (!before.isDirectory() || before.isSymbolicLink()) {
        throw new Error('discovery directory changed');
      }
      const entries = readdirSync(directory, { withFileTypes: true }).sort(
        (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
      entriesSeen += entries.length;
      if (entriesSeen > MAX_ENTRIES) {
        throw new Error('fingerprint entry limit');
      }
      for (const entry of entries) {
        if (
          isSensitiveComponent(entry.name) ||
          ignored.has(entry.name) ||
          entry.isSymbolicLink()
        ) {
          continue;
        }
        if (
          !entry.isDirectory() &&
          !(
            entry.isFile() &&
            (relevant.test(entry.name) || relevantNames.has(entry.name))
          )
        ) {
          continue;
        }
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        const info = lstatSync(absolute);
        if (info.isSymbolicLink()) {
          throw new Error('entry changed during verification');
        }
        hash.update(
          JSON.stringify([
            rel,
            info.isDirectory() ? 'd' : info.isFile() ? 'f' : 'other',
          ]),
        );
        if (info.isDirectory()) {
          inventory.set(rel, 'directory');
          metadata.set(rel, { kind: 'directory', size: 0 });
          directories.push(rel);
          visit(absolute, rel, depth + 1);
        } else if (info.isFile()) {
          const oversized = info.size > MAX_FILE_BYTES;
          totalBytes += oversized ? 0 : info.size;
          if (totalBytes > MAX_TOTAL_BYTES) {
            throw new Error('fingerprint byte limit');
          }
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
            ) {
              throw new Error('file replaced during verification');
            }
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

          const contentDigest = oversized
            ? createHash('sha256')
                .update(JSON.stringify(['oversized', info.size]))
                .digest('hex')
            : createHash('sha256').update(contents).digest('hex');
          const resolvedAbs = path.resolve(absolute);
          const trackerDigest = oversized
            ? undefined
            : createHash('sha256')
                .update(resolvedAbs)
                .update(contents)
                .digest('hex');
          metadata.set(rel, {
            kind: 'file',
            size: info.size,
            contentDigest,
            ...(trackerDigest ? { trackerDigest } : {}),
          });

          const text =
            !oversized &&
            info.size <= MAX_INPUT_BYTES &&
            (retainTexts ||
              entry.name === '.gitignore' ||
              previous !== undefined)
              ? contents.toString('utf8')
              : undefined;
          if (text !== undefined) {
            if (entry.name === '.gitignore') {
              gitignores.set(rel, { digest: contentDigest, text });
            }
            if (
              retainTexts &&
              trackerDigest &&
              preloadBytes + info.size <= MAX_PRELOAD_TEXT_BYTES
            ) {
              preloadBytes += info.size;
              texts.set(resolvedAbs, {
                actualPath: resolvedAbs,
                text,
                trackerDigest,
                size: info.size,
              });
            }
            if (
              previous &&
              previous.entries.get(rel) !== fileDigest &&
              relevant.test(rel)
            ) {
              changedText.set(rel, text);
            }
          }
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
    return {
      root,
      digest: hash.digest('hex'),
      entries: inventory,
      changedText,
      metadata,
      directories,
      gitignores,
      texts,
    };
  } catch {
    return undefined;
  }
}

/** Drop transient file texts and keep only digest metadata for session retention. */
export function stripTransientFingerprintTexts(
  snapshot: DiscoveryFingerprint,
): DiscoveryFingerprint {
  snapshot.texts.clear();
  snapshot.changedText.clear();
  return snapshot;
}
