import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { isSensitiveComponent } from '../discovery/source-files.js';

export type DependencySection =
  | 'dependencies'
  | 'devDependencies'
  | 'optionalDependencies'
  | 'peerDependencies';

/** A declared dependency whose name identifies exactly one workspace package. */
export interface WorkspaceDependency {
  name: string;
  specifier: string;
  section: DependencySection;
  targetPath: string;
  /** A name match is only a candidate: the package manager may resolve elsewhere. */
  evidence: 'explicit-workspace' | 'explicit-path' | 'name-match';
}

export interface WorkspaceSourceLayout {
  outDir: string;
  rootDir?: string;
}

export interface WorkspacePackage {
  /** Absolute path on the local filesystem. */
  path: string;
  /** Slash-separated path relative to the workspace root; '.' denotes the root. */
  relativePath: string;
  name?: string;
  version?: string;
  manifest: Record<string, unknown>;
  sourceLayout?: WorkspaceSourceLayout;
  internalDependencies: WorkspaceDependency[];
}

export interface Workspace {
  root: string;
  packages: WorkspacePackage[];
  warnings: string[];
}

/** Limits may be lowered by callers; they cannot exceed the safety defaults. */
export interface WorkspaceDiscoveryOptions {
  maxEntries?: number;
  maxDepth?: number;
}

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_WORKSPACE_ENTRIES = 100_000;
const MAX_WORKSPACE_DEPTH = 64;

const sections: DependencySection[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];
const ignoredDirectories = new Set([
  'node_modules',
  '.archweave',
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'coverage',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readOptional(
  file: string,
  preloaded?: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  const pre = preloaded?.get(path.resolve(file));
  if (pre !== undefined) return pre;
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) {
      throw new Error(
        `Refusing to read symlinked workspace configuration: ${file}`,
      );
    }
    if (!info.isFile())
      throw new Error(
        `Workspace configuration must be a regular file: ${file}`,
      );
    if (info.size > MAX_MANIFEST_BYTES)
      throw new Error(
        `Workspace configuration exceeds ${MAX_MANIFEST_BYTES} byte limit: ${file}`,
      );
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function normalizePackageSubdir(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replaceAll('\\', '/');
  if (!trimmed || path.posix.isAbsolute(trimmed)) return undefined;
  const normalized = path.posix.normalize(trimmed.replace(/^\.\//, ''));
  if (
    !normalized ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.split('/').includes('node_modules')
  )
    return undefined;
  return normalized === '.' ? '.' : normalized.replace(/\/+$/, '');
}

async function readSourceLayout(
  directory: string,
  preloaded?: ReadonlyMap<string, string>,
): Promise<WorkspaceSourceLayout | undefined> {
  for (const configName of ['tsconfig.json', 'tsconfig.build.json']) {
    const file = path.join(directory, configName);
    const contents = await readOptional(file, preloaded);
    if (contents === undefined) continue;
    const parsed = ts.parseConfigFileTextToJson(file, contents);
    if (parsed.error || !isRecord(parsed.config)) continue;
    const compilerOptions = parsed.config.compilerOptions;
    if (!isRecord(compilerOptions)) continue;
    const outDir = normalizePackageSubdir(compilerOptions.outDir);
    if (!outDir || outDir === '.') continue;
    const rootDir = normalizePackageSubdir(compilerOptions.rootDir);
    return rootDir ? { outDir, rootDir } : { outDir };
  }
  return undefined;
}

async function readManifest(
  directory: string,
  preloaded?: ReadonlyMap<string, string>,
): Promise<Record<string, unknown> | undefined> {
  const file = path.join(directory, 'package.json');
  const contents = await readOptional(file, preloaded);
  if (contents === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    throw new Error(
      `Invalid package manifest ${file}: ${(error as Error).message}`,
    );
  }
  if (!isRecord(value))
    throw new Error(`Package manifest must be an object: ${file}`);
  return value;
}

function packageJsonPatterns(
  manifest: Record<string, unknown> | undefined,
): string[] {
  const workspaces = manifest?.workspaces;
  const patterns = Array.isArray(workspaces)
    ? workspaces
    : isRecord(workspaces)
      ? workspaces.packages
      : undefined;
  if (patterns === undefined) return [];
  if (
    !Array.isArray(patterns) ||
    !patterns.every((item) => typeof item === 'string')
  ) {
    throw new Error(
      'The package.json workspaces field must contain an array of patterns',
    );
  }
  return patterns;
}

async function workspacePatterns(
  root: string,
  manifest: Record<string, unknown> | undefined,
  preloaded?: ReadonlyMap<string, string>,
): Promise<string[]> {
  const file = path.join(root, 'pnpm-workspace.yaml');
  const contents = await readOptional(file, preloaded);
  if (contents === undefined) return packageJsonPatterns(manifest);
  const config: unknown = parseYaml(contents);
  if (config === null) return [];
  if (!isRecord(config))
    throw new Error(`Workspace configuration must be an object: ${file}`);
  const patterns = config.packages;
  if (patterns === undefined) return [];
  if (
    !Array.isArray(patterns) ||
    !patterns.every((item) => typeof item === 'string')
  ) {
    throw new Error(`Workspace packages must be an array of patterns: ${file}`);
  }
  return patterns;
}

/** Discover package manifests without following symlinks or traversing installed dependencies. */
async function findDirectories(
  root: string,
  maxEntries: number,
  maxDepth: number,
): Promise<string[]> {
  const directories: string[] = [];
  let entriesSeen = 0;
  async function visit(relative: string, depth: number): Promise<void> {
    const entries = await readdir(path.join(root, relative), {
      withFileTypes: true,
    });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (++entriesSeen > maxEntries)
        throw new Error(
          `Workspace discovery exceeded maximum of ${maxEntries} directory entries`,
        );
      if (
        !entry.isDirectory() ||
        ignoredDirectories.has(entry.name) ||
        isSensitiveComponent(entry.name)
      )
        continue;
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (depth + 1 > maxDepth)
        throw new Error(
          `Workspace discovery exceeded maximum directory depth ${maxDepth}: ${next}`,
        );
      directories.push(next);
      await visit(next, depth + 1);
    }
  }
  await visit('', 0);
  return directories;
}

async function buildWorkspaceFromDirectories(
  root: string,
  rootManifest: Record<string, unknown> | undefined,
  patterns: string[],
  directories: readonly string[],
  preloaded?: ReadonlyMap<string, string>,
): Promise<Workspace> {
  const included = patterns
    .filter((pattern) => !pattern.startsWith('!'))
    .map((pattern) => picomatch(pattern.replace(/^\.\//, ''), { dot: true }));
  const excluded = patterns
    .filter((pattern) => pattern.startsWith('!'))
    .map((pattern) =>
      picomatch(pattern.slice(1).replace(/^\.\//, ''), { dot: true }),
    );
  const candidates = directories.filter(
    (directory) =>
      included.some((match) => match(directory)) &&
      !excluded.some((match) => match(directory)),
  );
  const entries: WorkspacePackage[] = [];
  const add = (
    relativePath: string,
    manifest: Record<string, unknown>,
    sourceLayout?: WorkspaceSourceLayout,
  ) => {
    entries.push({
      path:
        relativePath === '.'
          ? root
          : path.join(root, ...relativePath.split('/')),
      relativePath,
      name: typeof manifest.name === 'string' ? manifest.name : undefined,
      version:
        typeof manifest.version === 'string' ? manifest.version : undefined,
      manifest,
      ...(sourceLayout ? { sourceLayout } : {}),
      internalDependencies: [],
    });
  };
  if (rootManifest)
    add('.', rootManifest, await readSourceLayout(root, preloaded));
  for (const directory of candidates) {
    const packageDirectory = path.join(root, ...directory.split('/'));
    const manifest = await readManifest(packageDirectory, preloaded);
    if (manifest)
      add(
        directory,
        manifest,
        await readSourceLayout(packageDirectory, preloaded),
      );
  }
  const byName = new Map<string, WorkspacePackage[]>();
  for (const entry of entries) {
    if (entry.name)
      byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  const warnings: string[] = [];
  for (const [name, matches] of byName) {
    if (matches.length > 1)
      warnings.push(
        `Duplicate workspace package name "${name}": ${matches.map((item) => item.relativePath).join(', ')}`,
      );
  }
  for (const entry of entries) {
    for (const section of sections) {
      const dependencies = entry.manifest[section];
      if (!isRecord(dependencies)) continue;
      for (const [name, specifier] of Object.entries(dependencies).sort(
        ([a], [b]) => a.localeCompare(b, 'en'),
      )) {
        const matches = byName.get(name);
        if (typeof specifier !== 'string' || matches?.length !== 1) continue;
        const target = matches[0];
        if (!target || target === entry) continue;
        if (specifier.startsWith('workspace:')) {
          const range = specifier.slice('workspace:'.length);
          if (range.startsWith('.')) {
            if (path.resolve(entry.path, range) !== target.path) continue;
          } else if (!/^(?:\*|[~^](?:\d.*)?|\d.*)$/.test(range)) {
            // Workspace aliases can point to a differently named package.
            continue;
          }
        }
        // File/link protocols may explicitly point elsewhere despite a matching name.
        if (/^(?:file|link):/.test(specifier)) {
          const targetPath = path.resolve(
            entry.path,
            specifier.slice(specifier.indexOf(':') + 1),
          );
          if (targetPath !== target.path) continue;
        }
        // Registry aliases and git/HTTP dependencies do not imply a local package link.
        if (
          /^(?:npm:|https?:|git(?:\+|:)|github:|gitlab:|bitbucket:)/.test(
            specifier,
          )
        )
          continue;
        entry.internalDependencies.push({
          name,
          specifier,
          section,
          targetPath: target.relativePath,
          evidence: specifier.startsWith('workspace:')
            ? 'explicit-workspace'
            : /^(?:file|link):/.test(specifier)
              ? 'explicit-path'
              : 'name-match',
        });
      }
    }
  }
  return { root, packages: entries, warnings };
}

/**
 * Read workspace membership and declared internal dependency references.
 * A reference records a manifest declaration, not proof of a resolved installation,
 * import, or runtime relationship. Ambiguous duplicate names are left unresolved.
 */
export async function discoverWorkspace(
  rootDirectory: string,
  options: WorkspaceDiscoveryOptions = {},
): Promise<Workspace> {
  const maxEntries = options.maxEntries ?? MAX_WORKSPACE_ENTRIES;
  const maxDepth = options.maxDepth ?? MAX_WORKSPACE_DEPTH;
  if (
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 1 ||
    maxEntries > MAX_WORKSPACE_ENTRIES ||
    !Number.isSafeInteger(maxDepth) ||
    maxDepth < 0 ||
    maxDepth > MAX_WORKSPACE_DEPTH
  ) {
    throw new Error(
      'Workspace discovery limits must be integers within the allowed defaults',
    );
  }
  const root = realpathSync.native(path.resolve(rootDirectory));
  const rootManifest = await readManifest(root);
  const patterns = await workspacePatterns(root, rootManifest);
  const directories = patterns.length
    ? await findDirectories(root, maxEntries, maxDepth)
    : [];
  return buildWorkspaceFromDirectories(
    root,
    rootManifest,
    patterns,
    directories,
  );
}

/**
 * Build workspace package metadata directly from a pre-verified directory list
 * (skipping findDirectories traversal) while still parsing manifests safely.
 */
export async function discoverWorkspaceFromKnownDirectories(
  rootDirectory: string,
  directories: readonly string[],
  preloaded?: ReadonlyMap<string, string>,
): Promise<Workspace> {
  const root = realpathSync.native(path.resolve(rootDirectory));
  const rootManifest = await readManifest(root, preloaded);
  const patterns = await workspacePatterns(root, rootManifest, preloaded);
  return buildWorkspaceFromDirectories(
    root,
    rootManifest,
    patterns,
    patterns.length ? [...directories].sort() : [],
    preloaded,
  );
}

/** Canonical digest of workspace package metadata without machine-specific absolute paths. */
export function computeWorkspaceDigest(workspace: Workspace): string {
  const canonical = {
    packages: workspace.packages.map((pkg) => ({
      relativePath: pkg.relativePath,
      name: pkg.name ?? null,
      version: pkg.version ?? null,
      sourceLayout: pkg.sourceLayout ?? null,
      internalDependencies: pkg.internalDependencies,
    })),
    warnings: workspace.warnings,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export * from './resolve.js';
