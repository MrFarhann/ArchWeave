import { createHash, randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import { link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  validateArchitectureSnapshot,
  type ArchitectureSnapshot,
} from './index.js';

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 10_000;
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
  const name = fileName(id);
  const directory = await snapshotDirectory(root, false);
  if (!directory) throw new Error('Architecture snapshot not found');
  const file = path.join(directory, name);
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_SNAPSHOT_BYTES)
    throw new Error('Invalid architecture snapshot file');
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
    const data = await handle.readFile('utf8');
    const after = await handle.stat();
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs ||
      Buffer.byteLength(data) !== info.size
    )
      throw new Error('Architecture snapshot file changed during read');
    const snapshot = validateArchitectureSnapshot(JSON.parse(data) as unknown);
    if (snapshot.id !== id)
      throw new Error('Architecture snapshot identifier mismatch');
    return snapshot;
  } finally {
    await handle.close();
  }
}

/** List validated snapshots. A corrupt entry is reported instead of silently skipped. */
export async function listArchitectureSnapshots(
  root: string,
): Promise<ArchitectureSnapshot[]> {
  const directory = await snapshotDirectory(root, false);
  if (!directory) return [];
  const names = (await readdir(directory))
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .sort();
  if (names.length > MAX_SNAPSHOT_ENTRIES)
    throw new Error('Too many architecture snapshots');
  const snapshots: ArchitectureSnapshot[] = [];
  for (const name of names)
    snapshots.push(
      await readArchitectureSnapshot(root, `snapshot:${name.slice(0, -5)}`),
    );
  return snapshots;
}
