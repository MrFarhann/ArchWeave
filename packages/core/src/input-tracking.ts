import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import { isSensitiveComponent } from './discovery/source-files.js';

/** Records compiler/config probes, including missing candidates. Contents never leave memory. */
export class InputTracker {
  readonly #entries = new Map<string, { content: boolean; digest: string }>();
  #valid = true;
  #remainingBytes = 256 * 1024 * 1024;
  constructor(readonly root: string) {}

  private digest(file: string, content: boolean): string {
    const absolute = path.resolve(file);
    const rel = path.relative(this.root, absolute);
    if (
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel) ||
      rel.split(path.sep).some(isSensitiveComponent)
    )
      return 'excluded';
    // Resolve the closest existing ancestor before following links, including for
    // absent module-resolution candidates. Never inspect an external target.
    let parent = absolute;
    while (true) {
      try {
        lstatSync(parent);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
        const next = path.dirname(parent);
        if (next === parent) throw error;
        parent = next;
      }
    }
    const real = realpathSync.native(parent);
    const realRel = path.relative(this.root, real);
    if (
      realRel === '..' ||
      realRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRel) ||
      realRel.split(path.sep).some(isSensitiveComponent)
    )
      return 'excluded';
    if (parent !== absolute)
      return `missing:${real}:${path.relative(parent, absolute)}`;
    const link = lstatSync(absolute);
    const target = real;
    const info = lstatSync(target);
    if (!content || !info.isFile())
      return JSON.stringify([
        target,
        info.isFile(),
        info.isDirectory(),
        link.isSymbolicLink(),
      ]);
    // Match the largest supported bounded reader. Oversized data cannot be read
    // by analysis; metadata records when it becomes eligible for reading.
    if (info.size > 4 * 1024 * 1024)
      return JSON.stringify([target, info.size, info.mtimeMs, info.ctimeMs]);
    this.#remainingBytes -= info.size;
    if (this.#remainingBytes < 0)
      throw new Error('input fingerprint byte limit');
    const fd = openSync(
      target,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const opened = fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.size !== info.size ||
        opened.ino !== info.ino ||
        opened.dev !== info.dev
      )
        throw new Error('input replaced during fingerprint');
      const data = Buffer.alloc(info.size + 1);
      let offset = 0;
      while (offset < data.length) {
        const count = readSync(fd, data, offset, data.length - offset, null);
        if (!count) break;
        offset += count;
      }
      const after = fstatSync(fd);
      if (
        realpathSync.native(absolute) !== target ||
        info.size !== after.size ||
        info.mtimeMs !== after.mtimeMs ||
        info.ctimeMs !== after.ctimeMs ||
        offset !== info.size
      )
        throw new Error('input changed during fingerprint');
      return createHash('sha256')
        .update(target)
        .update(data.subarray(0, offset))
        .digest('hex');
    } finally {
      closeSync(fd);
    }
  }

  observe(file: string, content = false): void {
    const key = path.resolve(file);
    const existing = this.#entries.get(key);
    if (!existing && this.#entries.size >= 100_000) {
      this.#valid = false;
      return;
    }
    // Preserve the first observation to detect changes during analysis.
    if (existing && (existing.content || !content)) return;
    try {
      const digest = this.digest(key, content);
      if (existing && this.digest(key, false) !== existing.digest)
        this.#valid = false;
      this.#entries.set(key, { content, digest });
    } catch {
      this.#valid = false;
    }
  }

  verify(): boolean {
    if (!this.#valid || this.#entries.size > 100_000) return false;
    this.#remainingBytes = 256 * 1024 * 1024;
    try {
      for (const [file, entry] of this.#entries)
        if (this.digest(file, entry.content) !== entry.digest) return false;
      return true;
    } catch {
      return false;
    }
  }
}
