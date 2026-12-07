import { realpathSync } from 'node:fs';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isSensitiveComponent } from './discovery/source-files.js';

export interface WriteContainedFileOptions {
  readonly label?: string;
  readonly forbiddenPrefixes?: readonly string[];
}

export function validateWorkspaceRelativePath(
  relativePath: string,
  label = 'output',
  forbiddenPrefixes: readonly string[] = [],
): string {
  const normalized = relativePath.trim().replaceAll('\\', '/');
  if (
    !normalized ||
    path.posix.isAbsolute(normalized) ||
    path.win32.isAbsolute(normalized) ||
    normalized
      .split('/')
      .some((part) => part === '..' || isSensitiveComponent(part))
  ) {
    throw new Error(
      `Invalid ${label} path "${relativePath}": must remain within workspace root and not target sensitive paths such as .env`,
    );
  }
  const clean = path.posix.normalize(normalized);
  if (
    clean === '..' ||
    clean.startsWith('../') ||
    clean === '.' ||
    forbiddenPrefixes.some(
      (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
    )
  ) {
    throw new Error(
      `Invalid ${label} path "${relativePath}": targets a protected or invalid workspace path`,
    );
  }
  return clean;
}

export function assertContainedPath(
  root: string,
  target: string,
  label = 'Output',
): void {
  const rel = path.relative(root, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`${label} path escapes workspace root: ${target}`);
  }
}

export async function assertNoSymlinkAncestors(
  root: string,
  targetFile: string,
  label = 'output',
): Promise<void> {
  const rel = path.relative(root, targetFile);
  const parts = rel.split(path.sep).filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length - 1; i++) {
    current = path.join(current, parts[i]);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error(
          `Refusing to traverse symlinked or non-directory ${label} parent: ${current}`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
}

/** Write UTF-8 text to a workspace-relative path without traversing symlinks or escaping root. */
export async function writeContainedTextFile(
  directory: string,
  relativePath: string,
  content: string,
  options: WriteContainedFileOptions = {},
): Promise<string> {
  const label = options.label ?? 'output';
  const capLabel = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  const root = realpathSync.native(directory);
  const rel = validateWorkspaceRelativePath(
    relativePath,
    label,
    options.forbiddenPrefixes,
  );
  const file = path.resolve(root, rel);
  assertContainedPath(root, file, capLabel);
  await assertNoSymlinkAncestors(root, file, label);
  await mkdir(path.dirname(file), { recursive: true });
  const parentActual = realpathSync.native(path.dirname(file));
  assertContainedPath(root, parentActual, capLabel);
  try {
    const existing = await lstat(file);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(
        `Refusing to overwrite symlink or non-regular ${label}: ${file}`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeFile(file, content, 'utf8');
  return file;
}
