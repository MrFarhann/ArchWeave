import { createHash, randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { link, lstat, mkdir, open, opendir, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  validateArchitectureSnapshot,
  ARCHITECTURE_SNAPSHOT_ANALYZER_VERSION,
  type ArchitectureSnapshot,
} from './index.js';

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 10_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;
const MAX_PAGE_SIZE = 100;
const idPattern = /^snapshot:([a-f0-9]{64})$/;

function fileName(id: string): string {
  const match = idPattern.exec(id);
  if (!match) throw new Error('Invalid architecture snapshot identifier');
  return `${match[1]}.json`;
}

async function snapshotDirectory(
  root: string,
  create: boolean,
): Promise<string | undefined> {
  const canonicalRoot = realpathSync.native(root);
  let current = canonicalRoot;
  for (const component of ['.archweave', 'snapshots']) {
    current = path.join(current, component);
    if (create) {
      try {
        await mkdir(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new Error(`Snapshot directory must not be a symlink: ${current}`);
      if (realpathSync.native(current) !== current)
        throw new Error(
          `Snapshot directory resolves outside its expected path: ${current}`,
        );
    } catch (error) {
      if (!create && (error as NodeJS.ErrnoException).code === 'ENOENT')
        return undefined;
      throw error;
    }
  }
  return current;
}

/** Immutable atomic publication; an existing snapshot is never replaced. */
export async function writeArchitectureSnapshot(
  root: string,
  raw: unknown,
): Promise<string> {
  const snapshot = validateArchitectureSnapshot(raw);
  if (snapshot.analyzerVersion !== ARCHITECTURE_SNAPSHOT_ANALYZER_VERSION)
    throw new Error('Incompatible architecture snapshot analyzer version');
  const workspaceId = `workspace:${createHash('sha256').update(realpathSync.native(root)).digest('hex')}`;
  if (snapshot.workspaceId !== workspaceId)
    throw new Error('Snapshot belongs to a different workspace');
  const directory = await snapshotDirectory(root, true);
  if (!directory) throw new Error('Snapshot directory unavailable');
  const target = path.join(directory, fileName(snapshot.id));
  const content = `${JSON.stringify(snapshot, null, 2)}\n`;
  if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES)
    throw new Error('Architecture snapshot exceeds size limit');
  const temporary = path.join(directory, `.tmp-${randomUUID()}`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await readArchitectureSnapshot(root, snapshot.id);
      if (existing.id !== snapshot.id)
        throw new Error('Conflicting architecture snapshot');
    }
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return target;
}

/** Read from a fixed, bounded workspace-local path; no symlink targets are followed. */
export async function readArchitectureSnapshot(
  root: string,
  id: string,
): Promise<ArchitectureSnapshot> {
  return (await readSnapshot(root, id, MAX_SNAPSHOT_BYTES)).snapshot;
}

async function readSnapshot(
  root: string,
  id: string,
  remainingBytes: number,
): Promise<{ snapshot: ArchitectureSnapshot; bytes: number }> {
  const name = fileName(id);
  const directory = await snapshotDirectory(root, false);
  if (!directory) throw new Error('Architecture snapshot not found');
  const file = path.join(directory, name);
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_SNAPSHOT_BYTES)
    throw new Error('Invalid architecture snapshot file');
  if (info.size > remainingBytes)
    throw new Error('Architecture snapshot list exceeds aggregate size limit');
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      opened.size !== info.size
    )
      throw new Error('Architecture snapshot file changed during read');
    // Allocate a fixed buffer; readFile could allocate without bound if an
    // untrusted file grows after stat. One extra byte detects that growth.
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        null,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs ||
      offset !== info.size
    )
      throw new Error('Architecture snapshot file changed during read');
    const snapshot = validateArchitectureSnapshot(
      JSON.parse(buffer.subarray(0, offset).toString('utf8')) as unknown,
    );
    if (snapshot.id !== id)
      throw new Error('Architecture snapshot identifier mismatch');
    const workspaceId = `workspace:${createHash('sha256').update(realpathSync.native(root)).digest('hex')}`;
    if (snapshot.workspaceId !== workspaceId)
      throw new Error('Snapshot belongs to a different workspace');
    if (snapshot.analyzerVersion !== ARCHITECTURE_SNAPSHOT_ANALYZER_VERSION)
      throw new Error('Incompatible architecture snapshot analyzer version');
    return { snapshot, bytes: info.size };
  } finally {
    await handle.close();
  }
}

async function snapshotNames(root: string): Promise<string[]> {
  const directory = await snapshotDirectory(root, false);
  if (!directory) return [];
  const names: string[] = [];
  let seen = 0;
  // Limit all entries, including unrelated or malicious names, before retaining
  // them in memory. A page cursor is a snapshot ID in lexicographic order.
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (++seen > MAX_SNAPSHOT_ENTRIES)
      throw new Error('Too many snapshot directory entries');
    if (/^[a-f0-9]{64}\.json$/.test(entry.name)) names.push(entry.name);
  }
  return names.sort();
}

/** List validated snapshots with bounded enumeration and aggregate bytes. */
export async function listArchitectureSnapshots(
  root: string,
): Promise<ArchitectureSnapshot[]> {
  const names = await snapshotNames(root);
  const snapshots: ArchitectureSnapshot[] = [];
  let remaining = MAX_LIST_BYTES;
  for (const name of names) {
    const result = await readSnapshot(
      root,
      `snapshot:${name.slice(0, -5)}`,
      remaining,
    );
    remaining -= result.bytes;
    snapshots.push(result.snapshot);
  }
  return snapshots;
}

export interface ArchitectureSnapshotMetadata {
  id: string;
  workspaceId: string;
  analyzerVersion: string;
  complete: boolean;
  revision?: string;
  metrics: ArchitectureSnapshot['metrics'];
}

/** Metadata pages validate every returned snapshot; corrupt entries fail the page. */
export async function listArchitectureSnapshotPage(
  root: string,
  options: { limit?: number; after?: string } = {},
): Promise<{ snapshots: ArchitectureSnapshotMetadata[]; nextCursor?: string }> {
  const limit = options.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE)
    throw new Error('Invalid architecture snapshot page size');
  const after =
    options.after === undefined ? undefined : fileName(options.after);
  const names = (await snapshotNames(root)).filter(
    (name) => !after || name > after,
  );
  const selected = names.slice(0, limit);
  const snapshots: ArchitectureSnapshotMetadata[] = [];
  let remaining = MAX_LIST_BYTES;
  for (const name of selected) {
    const { snapshot, bytes } = await readSnapshot(
      root,
      `snapshot:${name.slice(0, -5)}`,
      remaining,
    );
    remaining -= bytes;
    snapshots.push({
      id: snapshot.id,
      workspaceId: snapshot.workspaceId,
      analyzerVersion: snapshot.analyzerVersion,
      complete: snapshot.complete,
      ...(snapshot.revision ? { revision: snapshot.revision } : {}),
      metrics: snapshot.metrics,
    });
  }
  const last = snapshots.at(-1);
  return {
    snapshots,
    ...(names.length > selected.length && last ? { nextCursor: last.id } : {}),
  };
}
