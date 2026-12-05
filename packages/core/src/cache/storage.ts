import { randomUUID } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  opendir,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import {
  ARCHWEAVE_ANALYZER_VERSION,
  ARCHWEAVE_TYPESCRIPT_VERSION,
  CACHE_GRAPH_SCHEMA_VERSION,
  CACHE_SCHEMA_VERSION,
  MAX_CACHE_AGGREGATE_BYTES,
  MAX_CACHE_DIR_ENTRIES,
  MAX_CACHE_GENERATION_BYTES,
  MAX_CACHE_METADATA_BYTES,
  MAX_CACHE_RETAINED_GENERATIONS,
  adapterCompatibilityMatches,
  computeCacheGenerationPayloadDigest,
  computeWorkspaceId,
  validateCacheGenerationRecord,
  validateCacheMetadata,
  type CacheAdapterCompatibility,
  type CacheClearResult,
  type CacheGenerationPayload,
  type CacheGenerationRecord,
  type CacheGenerationSummary,
  type CacheMetadata,
} from './types.js';

const GENERATION_FILE_RE = /^[a-f0-9]{64}\.json$/;
const TEMP_FILE_RE = /^\.tmp-[0-9]+-[a-f0-9-]+$/;
const LOCK_FILE_NAME = '.publish.lock';
const LOCK_STALE_MS = 30_000;
const TEMP_STALE_MS = 60_000;

export class UnsafeCachePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeCachePathError';
  }
}

export interface CachePathLayout {
  readonly canonicalRoot: string;
  readonly archweaveDir: string;
  readonly cacheDir: string;
  readonly generationsDir: string;
  readonly metadataFile: string;
  readonly lockFile: string;
}

export interface CacheStorageInventory {
  readonly exists: boolean;
  readonly cacheSizeBytes: number;
  readonly hasMetadata: boolean;
  readonly hasLock: boolean;
  readonly generationFiles: readonly string[];
  readonly tempFiles: readonly string[];
  readonly generationTempFiles: readonly string[];
  readonly unexpectedEntries: readonly string[];
}

export type CacheLoadResult =
  | {
      readonly state: 'loaded';
      readonly compatible: true;
      readonly cacheSizeBytes: number;
      readonly metadata: CacheMetadata;
      readonly record: CacheGenerationRecord;
      readonly fallbackReasons: readonly string[];
    }
  | {
      readonly state: 'miss' | 'incompatible' | 'corrupted' | 'unsafe';
      readonly compatible: false;
      readonly cacheSizeBytes: number;
      readonly metadata?: CacheMetadata;
      readonly fallbackReasons: readonly string[];
    };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientWindowsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

function assertContained(root: string, candidate: string, label: string): void {
  const rel = path.relative(root, candidate);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new UnsafeCachePathError(
      `Refusing ${label} escaping workspace root: ${candidate}`,
    );
  }
}

async function validateDirectoryComponent(
  canonicalRoot: string,
  dir: string,
  create: boolean,
  label: string,
): Promise<boolean> {
  if (create) {
    try {
      await mkdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(dir);
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new UnsafeCachePathError(
      `Refusing symlinked or non-directory ${label} path: ${dir}`,
    );
  }
  const actual = realpathSync.native(dir);
  assertContained(canonicalRoot, actual, label);
  if (actual !== dir) {
    throw new UnsafeCachePathError(
      `Cache ${label} path resolved outside canonical path: ${dir}`,
    );
  }
  return true;
}

export async function resolveCacheLayout(
  root: string,
  create: boolean,
): Promise<{ layout: CachePathLayout; exists: boolean }> {
  const canonicalRoot = realpathSync.native(path.resolve(root));
  const archweaveDir = path.join(canonicalRoot, '.archweave');
  const cacheDir = path.join(archweaveDir, 'cache');
  const generationsDir = path.join(cacheDir, 'generations');
  const layout: CachePathLayout = {
    canonicalRoot,
    archweaveDir,
    cacheDir,
    generationsDir,
    metadataFile: path.join(cacheDir, 'metadata.json'),
    lockFile: path.join(cacheDir, LOCK_FILE_NAME),
  };

  if (
    !(await validateDirectoryComponent(
      canonicalRoot,
      archweaveDir,
      create,
      '.archweave',
    ))
  ) {
    return { layout, exists: false };
  }
  if (
    !(await validateDirectoryComponent(
      canonicalRoot,
      cacheDir,
      create,
      'cache',
    ))
  ) {
    return { layout, exists: false };
  }
  const hasGenerations = await validateDirectoryComponent(
    canonicalRoot,
    generationsDir,
    create,
    'cache generations',
  );
  return { layout, exists: hasGenerations || !create };
}

async function readBoundedFile(
  canonicalRoot: string,
  filePath: string,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const info = await lstat(filePath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new UnsafeCachePathError(
          `Refusing symlinked or non-regular ${label}: ${filePath}`,
        );
      }
      if (info.size > maxBytes) {
        throw new Error(
          `Cache ${label} exceeds ${maxBytes} byte limit: ${filePath}`,
        );
      }
      const actual = realpathSync.native(filePath);
      assertContained(canonicalRoot, actual, label);
      if (actual !== filePath) {
        throw new UnsafeCachePathError(
          `Cache ${label} resolved outside expected path: ${filePath}`,
        );
      }
      const handle = await open(
        filePath,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.dev !== info.dev ||
          opened.ino !== info.ino ||
          opened.size !== info.size
        ) {
          throw new Error(`Cache ${label} changed during read`);
        }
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
        ) {
          throw new Error(`Cache ${label} changed during read`);
        }
        return buffer.subarray(0, offset);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (
        attempt < 7 &&
        !(error instanceof UnsafeCachePathError) &&
        isTransientWindowsError(error)
      ) {
        await sleep(15 + attempt * 10);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Unable to read cache ${label}`);
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt < 7 && isTransientWindowsError(error)) {
        await sleep(15 + attempt * 15);
        continue;
      }
      throw error;
    }
  }
}

async function writeTempAtomicFile(
  dir: string,
  content: string,
): Promise<string> {
  const tempPath = path.join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  const handle = await open(tempPath, 'wx', 0o600);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  return tempPath;
}

export async function inspectCacheStorageInventory(
  root: string,
): Promise<CacheStorageInventory> {
  const { layout, exists } = await resolveCacheLayout(root, false);
  let cacheExists = false;
  try {
    await lstat(layout.cacheDir);
    cacheExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        exists: false,
        cacheSizeBytes: 0,
        hasMetadata: false,
        hasLock: false,
        generationFiles: [],
        tempFiles: [],
        generationTempFiles: [],
        unexpectedEntries: [],
      };
    }
    throw error;
  }
  if (!cacheExists && !exists) {
    return {
      exists: false,
      cacheSizeBytes: 0,
      hasMetadata: false,
      hasLock: false,
      generationFiles: [],
      tempFiles: [],
      generationTempFiles: [],
      unexpectedEntries: [],
    };
  }

  let cacheSizeBytes = 0;
  let seen = 0;
  let hasMetadata = false;
  let hasLock = false;
  let hasGenerationsDir = false;
  const generationFiles: string[] = [];
  const tempFiles: string[] = [];
  const generationTempFiles: string[] = [];
  const unexpectedEntries: string[] = [];

  const cacheEntries = await opendir(layout.cacheDir);
  for await (const entry of cacheEntries) {
    if (++seen > MAX_CACHE_DIR_ENTRIES) {
      throw new Error(
        `Cache directory exceeds maximum of ${MAX_CACHE_DIR_ENTRIES} entries`,
      );
    }
    const target = path.join(layout.cacheDir, entry.name);
    const info = await lstat(target);
    if (info.isSymbolicLink()) {
      throw new UnsafeCachePathError(
        `Refusing symlink inside cache directory: ${target}`,
      );
    }
    if (entry.name === 'generations') {
      if (!info.isDirectory()) {
        throw new UnsafeCachePathError(
          `Expected generations directory in cache: ${target}`,
        );
      }
      hasGenerationsDir = true;
      continue;
    }
    if (!info.isFile()) {
      unexpectedEntries.push(entry.name);
      continue;
    }
    cacheSizeBytes += info.size;
    if (entry.name === 'metadata.json') {
      hasMetadata = true;
    } else if (entry.name === LOCK_FILE_NAME) {
      hasLock = true;
    } else if (TEMP_FILE_RE.test(entry.name)) {
      tempFiles.push(entry.name);
    } else {
      unexpectedEntries.push(entry.name);
    }
  }

  if (hasGenerationsDir) {
    const genEntries = await opendir(layout.generationsDir);
    for await (const entry of genEntries) {
      if (++seen > MAX_CACHE_DIR_ENTRIES) {
        throw new Error(
          `Cache generations directory exceeds maximum of ${MAX_CACHE_DIR_ENTRIES} entries`,
        );
      }
      const target = path.join(layout.generationsDir, entry.name);
      const info = await lstat(target);
      if (info.isSymbolicLink()) {
        throw new UnsafeCachePathError(
          `Refusing symlink inside cache generations directory: ${target}`,
        );
      }
      if (!info.isFile()) {
        unexpectedEntries.push(`generations/${entry.name}`);
        continue;
      }
      cacheSizeBytes += info.size;
      if (GENERATION_FILE_RE.test(entry.name)) {
        generationFiles.push(entry.name);
      } else if (TEMP_FILE_RE.test(entry.name)) {
        generationTempFiles.push(entry.name);
      } else {
        unexpectedEntries.push(`generations/${entry.name}`);
      }
    }
  }

  if (cacheSizeBytes > MAX_CACHE_AGGREGATE_BYTES) {
    throw new Error(
      `Cache storage exceeds ${MAX_CACHE_AGGREGATE_BYTES} byte aggregate limit`,
    );
  }

  return {
    exists: true,
    cacheSizeBytes,
    hasMetadata,
    hasLock,
    generationFiles: generationFiles.sort(),
    tempFiles: tempFiles.sort(),
    generationTempFiles: generationTempFiles.sort(),
    unexpectedEntries: unexpectedEntries.sort(),
  };
}

export async function loadPersistentCache(
  root: string,
  expected: {
    readonly configFile: string;
    readonly configDigest: string;
    readonly adapterCompatibility: CacheAdapterCompatibility;
  },
): Promise<CacheLoadResult> {
  let layout: CachePathLayout;
  let inventory: CacheStorageInventory;
  try {
    layout = (await resolveCacheLayout(root, false)).layout;
    inventory = await inspectCacheStorageInventory(root);
  } catch (error) {
    if (error instanceof UnsafeCachePathError) {
      return {
        state: 'unsafe',
        compatible: false,
        cacheSizeBytes: 0,
        fallbackReasons: [error.message],
      };
    }
    return {
      state: 'corrupted',
      compatible: false,
      cacheSizeBytes: 0,
      fallbackReasons: [error instanceof Error ? error.message : String(error)],
    };
  }

  if (!inventory.exists) {
    return {
      state: 'miss',
      compatible: false,
      cacheSizeBytes: 0,
      fallbackReasons: ['Persistent cache does not exist yet'],
    };
  }

  if (inventory.unexpectedEntries.length > 0) {
    return {
      state: 'corrupted',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      fallbackReasons: [
        `Unexpected entries inside cache directory: ${inventory.unexpectedEntries.join(', ')}`,
      ],
    };
  }

  if (!inventory.hasMetadata) {
    return {
      state: inventory.generationFiles.length > 0 ? 'corrupted' : 'miss',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      fallbackReasons: [
        inventory.generationFiles.length > 0
          ? 'Cache metadata.json is missing while generation files exist'
          : 'Persistent cache metadata.json does not exist yet',
      ],
    };
  }

  let metadata: CacheMetadata;
  try {
    const rawBuffer = await readBoundedFile(
      layout.canonicalRoot,
      layout.metadataFile,
      MAX_CACHE_METADATA_BYTES,
      'metadata',
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBuffer.toString('utf8')) as unknown;
    } catch {
      throw new Error('Malformed JSON in cache metadata');
    }
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      const candidate = parsed as Record<string, unknown>;
      if (
        typeof candidate.schemaVersion === 'number' &&
        Number.isInteger(candidate.schemaVersion) &&
        candidate.schemaVersion >= 1 &&
        candidate.schemaVersion !== CACHE_SCHEMA_VERSION
      ) {
        return {
          state: 'incompatible',
          compatible: false,
          cacheSizeBytes: inventory.cacheSizeBytes,
          fallbackReasons: [
            `Cache schema version ${candidate.schemaVersion} does not match supported version ${CACHE_SCHEMA_VERSION}`,
          ],
        };
      }
      if (
        typeof candidate.graphSchemaVersion === 'number' &&
        Number.isInteger(candidate.graphSchemaVersion) &&
        candidate.graphSchemaVersion >= 1 &&
        candidate.graphSchemaVersion !== CACHE_GRAPH_SCHEMA_VERSION
      ) {
        return {
          state: 'incompatible',
          compatible: false,
          cacheSizeBytes: inventory.cacheSizeBytes,
          fallbackReasons: [
            `Cache graph schema version ${candidate.graphSchemaVersion} does not match supported version ${CACHE_GRAPH_SCHEMA_VERSION}`,
          ],
        };
      }
    }
    metadata = validateCacheMetadata(parsed);
  } catch (error) {
    if (error instanceof UnsafeCachePathError) {
      return {
        state: 'unsafe',
        compatible: false,
        cacheSizeBytes: inventory.cacheSizeBytes,
        fallbackReasons: [error.message],
      };
    }
    return {
      state: 'corrupted',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      fallbackReasons: [
        `Corrupted cache metadata: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  const expectedWorkspaceId = computeWorkspaceId(layout.canonicalRoot);
  if (metadata.workspaceId !== expectedWorkspaceId) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        'Cache workspace identity does not match workspace root',
      ],
    };
  }
  if (metadata.analyzerVersion !== ARCHWEAVE_ANALYZER_VERSION) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        `Cache analyzer version "${metadata.analyzerVersion}" does not match "${ARCHWEAVE_ANALYZER_VERSION}"`,
      ],
    };
  }
  if (metadata.typescriptVersion !== ARCHWEAVE_TYPESCRIPT_VERSION) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        `Cache TypeScript version "${metadata.typescriptVersion}" does not match "${ARCHWEAVE_TYPESCRIPT_VERSION}"`,
      ],
    };
  }

  if (metadata.generations.length === 0) {
    return {
      state: 'miss',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: ['Persistent cache has no recorded generations'],
    };
  }

  const latestSummary = metadata.latestGenerationId
    ? metadata.generations.find(
        (entry) => entry.generationId === metadata.latestGenerationId,
      )
    : undefined;
  const candidateSummary =
    latestSummary &&
    latestSummary.configFile === expected.configFile &&
    latestSummary.configDigest === expected.configDigest
      ? latestSummary
      : metadata.generations.find(
          (entry) =>
            entry.configFile === expected.configFile &&
            entry.configDigest === expected.configDigest,
        );

  if (!candidateSummary) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        'Cached configuration digest or config file does not match current configuration',
      ],
    };
  }

  const genFile = path.join(layout.generationsDir, candidateSummary.file);
  let record: CacheGenerationRecord;
  try {
    const rawBuffer = await readBoundedFile(
      layout.canonicalRoot,
      genFile,
      MAX_CACHE_GENERATION_BYTES,
      'generation record',
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBuffer.toString('utf8')) as unknown;
    } catch {
      throw new Error('Malformed JSON in cache generation record');
    }
    record = validateCacheGenerationRecord(parsed);
    if (record.generationId !== candidateSummary.generationId) {
      throw new Error('Generation identifier mismatch with metadata summary');
    }
  } catch (error) {
    if (error instanceof UnsafeCachePathError) {
      return {
        state: 'unsafe',
        compatible: false,
        cacheSizeBytes: inventory.cacheSizeBytes,
        metadata,
        fallbackReasons: [error.message],
      };
    }
    return {
      state: 'corrupted',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        `Corrupted cache generation record: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  if (record.workspaceId !== expectedWorkspaceId) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: ['Cached generation belongs to a different workspace'],
    };
  }
  if (record.analyzerVersion !== ARCHWEAVE_ANALYZER_VERSION) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        `Cached generation analyzer version "${record.analyzerVersion}" is incompatible`,
      ],
    };
  }
  if (record.typescriptVersion !== ARCHWEAVE_TYPESCRIPT_VERSION) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        `Cached generation TypeScript version "${record.typescriptVersion}" is incompatible`,
      ],
    };
  }
  if (
    record.configFile !== expected.configFile ||
    record.configDigest !== expected.configDigest
  ) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: ['Configuration changed since cached generation'],
    };
  }
  if (
    !adapterCompatibilityMatches(
      record.adapterCompatibility,
      expected.adapterCompatibility,
    )
  ) {
    return {
      state: 'incompatible',
      compatible: false,
      cacheSizeBytes: inventory.cacheSizeBytes,
      metadata,
      fallbackReasons: [
        'Registered adapters or rules changed since cached generation',
      ],
    };
  }

  return {
    state: 'loaded',
    compatible: true,
    cacheSizeBytes: inventory.cacheSizeBytes,
    metadata,
    record,
    fallbackReasons: [],
  };
}

async function acquirePublishLock(
  canonicalRoot: string,
  lockFile: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const handle = await open(lockFile, 'wx', 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          'utf8',
        );
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        if (attempt < 39 && isTransientWindowsError(error)) {
          await sleep(15 + (attempt % 5) * 10);
          continue;
        }
        throw error;
      }
      try {
        const info = await lstat(lockFile);
        if (info.isSymbolicLink() || !info.isFile()) {
          throw new UnsafeCachePathError(
            `Refusing symlinked or non-regular cache lock: ${lockFile}`,
          );
        }
        assertContained(canonicalRoot, realpathSync.native(lockFile), 'lock');
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await unlink(lockFile).catch((unlinkErr: NodeJS.ErrnoException) => {
            if (unlinkErr.code !== 'ENOENT') throw unlinkErr;
          });
          continue;
        }
      } catch (statError) {
        if (statError instanceof UnsafeCachePathError) throw statError;
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue;
      }
      await sleep(20 + (attempt % 5) * 10);
    }
  }
  return false;
}

async function cleanupStaleTempFiles(dir: string): Promise<void> {
  const now = Date.now();
  const entries = await opendir(dir);
  for await (const entry of entries) {
    if (!TEMP_FILE_RE.test(entry.name)) continue;
    const candidate = path.join(dir, entry.name);
    try {
      const info = await lstat(candidate);
      if (info.isSymbolicLink() || !info.isFile()) continue;
      if (now - info.mtimeMs > TEMP_STALE_MS) {
        await unlink(candidate).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err;
        });
      }
    } catch {
      // Best-effort cleanup of stale temp files only.
    }
  }
}

export async function publishPersistentCache(
  root: string,
  payloadInput: CacheGenerationPayload,
): Promise<{ published: boolean; cacheSizeBytes: number; reason?: string }> {
  const { layout } = await resolveCacheLayout(root, true);
  const locked = await acquirePublishLock(
    layout.canonicalRoot,
    layout.lockFile,
  );
  if (!locked) {
    return {
      published: false,
      cacheSizeBytes: 0,
      reason: 'Timed out acquiring cache publication lock',
    };
  }
  try {
    await cleanupStaleTempFiles(layout.cacheDir);
    await cleanupStaleTempFiles(layout.generationsDir);

    const payloadDigest = computeCacheGenerationPayloadDigest(payloadInput);
    const record: CacheGenerationRecord = validateCacheGenerationRecord({
      ...payloadInput,
      payloadDigest,
    });
    const recordJson = `${JSON.stringify(record)}\n`;
    const recordBytes = Buffer.byteLength(recordJson, 'utf8');
    if (recordBytes > MAX_CACHE_GENERATION_BYTES) {
      return {
        published: false,
        cacheSizeBytes: 0,
        reason: `Generation record exceeds ${MAX_CACHE_GENERATION_BYTES} byte limit`,
      };
    }

    const generationFileName = `${record.generationId}.json`;
    const generationTarget = path.join(
      layout.generationsDir,
      generationFileName,
    );
    const tempGen = await writeTempAtomicFile(
      layout.generationsDir,
      recordJson,
    );
    try {
      let existingTargetValid = false;
      try {
        await link(tempGen, generationTarget);
        existingTargetValid = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        try {
          const existingBuffer = await readBoundedFile(
            layout.canonicalRoot,
            generationTarget,
            MAX_CACHE_GENERATION_BYTES,
            'existing generation',
          );
          const existingRecord = validateCacheGenerationRecord(
            JSON.parse(existingBuffer.toString('utf8')) as unknown,
          );
          if (
            existingRecord.generationId === record.generationId &&
            existingRecord.payloadDigest === record.payloadDigest
          ) {
            existingTargetValid = true;
          }
        } catch (readErr) {
          if (readErr instanceof UnsafeCachePathError) throw readErr;
        }
        if (!existingTargetValid) {
          await renameWithRetry(tempGen, generationTarget);
        }
      }
    } finally {
      await unlink(tempGen).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }

    let previousGenerations: CacheGenerationSummary[] = [];
    try {
      const prevRaw = await readBoundedFile(
        layout.canonicalRoot,
        layout.metadataFile,
        MAX_CACHE_METADATA_BYTES,
        'existing metadata',
      );
      const prevMeta = validateCacheMetadata(
        JSON.parse(prevRaw.toString('utf8')) as unknown,
      );
      if (
        prevMeta.workspaceId === record.workspaceId &&
        prevMeta.analyzerVersion === record.analyzerVersion &&
        prevMeta.typescriptVersion === record.typescriptVersion
      ) {
        previousGenerations = [...prevMeta.generations];
      }
    } catch (error) {
      if (error instanceof UnsafeCachePathError) throw error;
      previousGenerations = [];
    }

    const newSummary: CacheGenerationSummary = {
      generationId: record.generationId,
      file: generationFileName,
      createdAt: record.createdAt,
      configFile: record.configFile,
      configDigest: record.configDigest,
      complete: record.complete,
      fileCount: record.metrics.files,
      sizeBytes: recordBytes,
    };

    const retained: CacheGenerationSummary[] = [newSummary];
    let aggregateGenBytes = recordBytes;
    const droppedFiles = new Set<string>();
    for (const summary of previousGenerations) {
      if (summary.generationId === newSummary.generationId) continue;
      const summaryPath = path.join(layout.generationsDir, summary.file);
      let fileSize: number;
      try {
        const info = await lstat(summaryPath);
        if (info.isSymbolicLink() || !info.isFile()) continue;
        fileSize = info.size;
      } catch {
        continue;
      }
      if (
        retained.length < MAX_CACHE_RETAINED_GENERATIONS &&
        aggregateGenBytes + fileSize <= MAX_CACHE_AGGREGATE_BYTES - 1024 * 1024
      ) {
        retained.push({ ...summary, sizeBytes: fileSize });
        aggregateGenBytes += fileSize;
      } else {
        droppedFiles.add(summary.file);
      }
    }

    const metadata: CacheMetadata = validateCacheMetadata({
      schemaVersion: CACHE_SCHEMA_VERSION,
      workspaceId: record.workspaceId,
      analyzerVersion: ARCHWEAVE_ANALYZER_VERSION,
      typescriptVersion: ARCHWEAVE_TYPESCRIPT_VERSION,
      graphSchemaVersion: CACHE_GRAPH_SCHEMA_VERSION,
      latestGenerationId: record.generationId,
      updatedAt: record.createdAt,
      generations: retained,
    });
    const metadataJson = `${JSON.stringify(metadata, null, 2)}\n`;
    const metadataBytes = Buffer.byteLength(metadataJson, 'utf8');
    if (metadataBytes > MAX_CACHE_METADATA_BYTES) {
      return {
        published: false,
        cacheSizeBytes: aggregateGenBytes,
        reason: `Metadata exceeds ${MAX_CACHE_METADATA_BYTES} byte limit`,
      };
    }

    const tempMeta = await writeTempAtomicFile(layout.cacheDir, metadataJson);
    try {
      await renameWithRetry(tempMeta, layout.metadataFile);
    } finally {
      await unlink(tempMeta).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }

    for (const file of droppedFiles) {
      const target = path.join(layout.generationsDir, file);
      try {
        const info = await lstat(target);
        if (!info.isSymbolicLink() && info.isFile()) {
          await unlink(target);
        }
      } catch {
        // Ignore already removed generation files.
      }
    }

    return {
      published: true,
      cacheSizeBytes: aggregateGenBytes + metadataBytes,
    };
  } finally {
    await unlink(layout.lockFile).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
  }
}

export async function clearAnalysisCache(
  root: string,
): Promise<CacheClearResult> {
  const { layout } = await resolveCacheLayout(root, false);
  const inventory = await inspectCacheStorageInventory(root);
  if (!inventory.exists) {
    return {
      root: layout.canonicalRoot,
      cacheDirectory: layout.cacheDir,
      existed: false,
      cleared: true,
      removedFiles: 0,
      removedBytes: 0,
      preserved: [
        'source',
        'config',
        'baselines',
        'snapshots',
        'agent-instructions',
      ],
    };
  }

  if (inventory.unexpectedEntries.length > 0) {
    throw new UnsafeCachePathError(
      `Refusing to clear ambiguous cache directory containing non-cache entries: ${inventory.unexpectedEntries.join(', ')}`,
    );
  }

  let removedFiles = 0;
  let removedBytes = 0;

  const removeRegularFile = async (filePath: string): Promise<void> => {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new UnsafeCachePathError(
        `Refusing to remove symlinked or non-regular cache file: ${filePath}`,
      );
    }
    assertContained(
      layout.canonicalRoot,
      realpathSync.native(filePath),
      'cache file',
    );
    await unlink(filePath);
    removedFiles += 1;
    removedBytes += info.size;
  };

  for (const name of inventory.generationFiles) {
    await removeRegularFile(path.join(layout.generationsDir, name));
  }
  for (const name of inventory.generationTempFiles) {
    await removeRegularFile(path.join(layout.generationsDir, name));
  }
  if (inventory.hasMetadata) {
    await removeRegularFile(layout.metadataFile);
  }
  for (const name of inventory.tempFiles) {
    await removeRegularFile(path.join(layout.cacheDir, name));
  }
  if (inventory.hasLock) {
    await removeRegularFile(layout.lockFile);
  }

  await rmdir(layout.generationsDir).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY') throw err;
  });
  await rmdir(layout.cacheDir).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY') throw err;
  });

  return {
    root: layout.canonicalRoot,
    cacheDirectory: layout.cacheDir,
    existed: true,
    cleared: true,
    removedFiles,
    removedBytes,
    preserved: [
      'source',
      'config',
      'baselines',
      'snapshots',
      'agent-instructions',
    ],
  };
}
