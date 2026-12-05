import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type Dirent,
} from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import picomatch from 'picomatch';
import type { AnalysisDiagnostic } from '../analysis-types.js';

export const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
const MAX_DEPTH = 64;

const sourcePattern = /\.(?:[cm]?[jt]sx?)$/i;
const candidatePattern = /\.(?:[cm]?[jt]sx?|vue)$/i;
const candidateConfigs = new Set([
  'angular.json',
  'nest-cli.json',
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
]);
const excluded = new Set([
  'node_modules',
  '.git',
  '.archweave',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
]);
export const slash = (value: string): string => value.split(path.sep).join('/');

/** Exclude sensitive names before discovery or compiler reads, regardless of ignore rules. */
export function isSensitiveComponent(value: string): boolean {
  const name = value.toLowerCase();
  return (
    name.startsWith('.env') ||
    [
      '.git',
      '.hg',
      '.svn',
      '.ssh',
      '.gnupg',
      '.npmrc',
      '.netrc',
      '.pypirc',
      '.git-credentials',
      'credentials',
      'credentials.json',
      'id_rsa',
      'id_dsa',
      'id_ecdsa',
      'id_ed25519',
    ].includes(name) ||
    /\.(?:pem|key|p12|pfx)$/.test(name)
  );
}

export interface DiscoveryOptions {
  include?: readonly string[];
  exclude?: readonly string[];
}

const compareCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

export function discoverSourceFiles(
  projectRoot: string,
  diagnostics: AnalysisDiagnostic[] = [],
  options: DiscoveryOptions = {},
): {
  root: string;
  files: string[];
  candidateFiles: string[];
} {
  const root = realpathSync.native(path.resolve(projectRoot));
  const includeMatchers = options.include?.length
    ? options.include.map((pattern) =>
        picomatch(pattern.replace(/^\.\//, ''), { dot: false }),
      )
    : undefined;
  const excludeMatchers = options.exclude?.length
    ? options.exclude.map((pattern) =>
        picomatch(pattern.replace(/^\.\//, ''), { dot: true }),
      )
    : undefined;
  const isExcludedByConfig = (relative: string, isDir: boolean): boolean => {
    if (!excludeMatchers?.length) return false;
    return excludeMatchers.some(
      (match) => match(relative) || (isDir && match(`${relative}/`)),
    );
  };
  const isIncludedByConfig = (relative: string): boolean => {
    if (!includeMatchers?.length) return true;
    return includeMatchers.some((match) => match(relative));
  };
  const files: string[] = [];
  const candidateFiles: string[] = [];
  let entriesSeen = 0;
  let limitReported = false;
  const report = (absolute: string, message: string) =>
    diagnostics.push({
      file: slash(path.relative(root, absolute)) || '.',
      message,
      category: 'incomplete',
      line: 1,
      column: 1,
    });
  function walk(
    directory: string,
    parents: Array<{ base: string; matcher: Ignore }>,
    depth: number,
  ): void {
    if (depth > MAX_DEPTH) {
      report(
        directory,
        `Discovery skipped directory beyond maximum depth ${MAX_DEPTH}`,
      );
      return;
    }
    if (limitReported) return;
    const ignoreFile = path.join(directory, '.gitignore');
    const rules = [...parents];
    try {
      if (existsSync(ignoreFile) && !lstatSync(ignoreFile).isSymbolicLink()) {
        if (statSync(ignoreFile).size > MAX_INPUT_BYTES) {
          report(
            ignoreFile,
            'Ignore file exceeds input size limit; directory skipped',
          );
          return;
        }
        rules.push({
          base: directory,
          matcher: ignore().add(readFileSync(ignoreFile, 'utf8')),
        });
      }
    } catch (error) {
      report(
        ignoreFile,
        `Could not read ignore file; directory skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      report(
        directory,
        `Could not read directory: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    for (const entry of entries.sort((a, b) =>
      compareCodePoint(a.name, b.name),
    )) {
      if (++entriesSeen > MAX_ENTRIES) {
        report(directory, `Discovery stopped after ${MAX_ENTRIES} entries`);
        limitReported = true;
        return;
      }
      if (entry.isSymbolicLink() || isSensitiveComponent(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      let ignored = false;
      for (const rule of rules) {
        const relative =
          slash(path.relative(rule.base, absolute)) +
          (entry.isDirectory() ? '/' : '');
        const result = rule.matcher.test(relative);
        if (result.ignored) ignored = true;
        else if (result.unignored) ignored = false;
      }
      if (ignored) continue;
      if (entry.isDirectory()) {
        const relDir = slash(path.relative(root, absolute));
        if (!excluded.has(entry.name) && !isExcludedByConfig(relDir, true))
          walk(absolute, rules, depth + 1);
        if (limitReported) return;
      } else if (entry.isFile()) {
        const relative = slash(path.relative(root, absolute));
        if (isExcludedByConfig(relative, false)) continue;
        const isRootConfig =
          !relative.includes('/') && candidateConfigs.has(entry.name);
        if (!isRootConfig && !isIncludedByConfig(relative)) continue;
        if (
          candidatePattern.test(entry.name) ||
          candidateConfigs.has(entry.name)
        ) {
          try {
            if (statSync(absolute).size > MAX_INPUT_BYTES) {
              report(
                absolute,
                `Input exceeds ${MAX_INPUT_BYTES} byte limit; file skipped`,
              );
              continue;
            }
          } catch (error) {
            report(
              absolute,
              `Could not inspect file: ${error instanceof Error ? error.message : String(error)}`,
            );
            continue;
          }
        }
        if (
          candidatePattern.test(entry.name) ||
          candidateConfigs.has(entry.name)
        )
          candidateFiles.push(relative);
        if (sourcePattern.test(entry.name) && !entry.name.endsWith('.d.ts'))
          files.push(relative);
      }
    }
  }
  walk(root, [], 0);
  return { root, files: files.sort(), candidateFiles: candidateFiles.sort() };
}

export interface DiscoverySnapshotEntry {
  readonly kind: 'directory' | 'file';
  readonly size: number;
  readonly contentDigest?: string;
}

export interface DiscoverySnapshotView {
  readonly root: string;
  readonly entries: ReadonlyMap<string, DiscoverySnapshotEntry>;
  readonly gitignores: ReadonlyMap<string, { digest: string; text: string }>;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * Collect the exact active directories and .gitignore inputs from a single-pass
 * snapshot using the same pruning rules as discoverSourceFiles().
 */
export function collectActiveDiscoveryFromSnapshot(
  snapshot: DiscoverySnapshotView,
  options: DiscoveryOptions = {},
):
  | {
      valid: true;
      activeDirs: Set<string>;
      dirRules: Map<string, Array<{ base: string; matcher: Ignore }>>;
      ignoreInputs: Array<{ path: string; digest: string }>;
      isExcludedByConfig: (relative: string, isDir: boolean) => boolean;
      isIncludedByConfig: (relative: string) => boolean;
    }
  | { valid: false } {
  const includeMatchers = options.include?.length
    ? options.include.map((pattern) =>
        picomatch(pattern.replace(/^\.\//, ''), { dot: false }),
      )
    : undefined;
  const excludeMatchers = options.exclude?.length
    ? options.exclude.map((pattern) =>
        picomatch(pattern.replace(/^\.\//, ''), { dot: true }),
      )
    : undefined;
  const isExcludedByConfig = (relative: string, isDir: boolean): boolean => {
    if (!excludeMatchers?.length) return false;
    return excludeMatchers.some(
      (match) => match(relative) || (isDir && match(`${relative}/`)),
    );
  };
  const isIncludedByConfig = (relative: string): boolean => {
    if (!includeMatchers?.length) return true;
    return includeMatchers.some((match) => match(relative));
  };

  const dirs = [''];
  for (const [rel, meta] of snapshot.entries) {
    if (meta.kind === 'directory') dirs.push(rel);
  }
  dirs.sort((a, b) => {
    const depthA = a === '' ? 0 : a.split('/').length;
    const depthB = b === '' ? 0 : b.split('/').length;
    return depthA - depthB || compareCodePoint(a, b);
  });

  const dirRules = new Map<string, Array<{ base: string; matcher: Ignore }>>();
  const activeDirs = new Set<string>();
  const ignoreInputs: Array<{ path: string; digest: string }> = [];

  for (const dirRel of dirs) {
    if (dirRel !== '') {
      const parentRel = dirRel.includes('/')
        ? dirRel.slice(0, dirRel.lastIndexOf('/'))
        : '';
      if (!activeDirs.has(parentRel)) continue;
      const baseName = dirRel.includes('/')
        ? dirRel.slice(dirRel.lastIndexOf('/') + 1)
        : dirRel;
      if (isSensitiveComponent(baseName) || excluded.has(baseName)) continue;
      const parentRules = dirRules.get(parentRel) ?? [];
      let ignoredDir = false;
      for (const rule of parentRules) {
        const relToBase = rule.base
          ? dirRel.slice(rule.base.length + 1)
          : dirRel;
        const result = rule.matcher.test(`${relToBase}/`);
        if (result.ignored) ignoredDir = true;
        else if (result.unignored) ignoredDir = false;
      }
      if (ignoredDir || isExcludedByConfig(dirRel, true)) continue;
    }

    const parentRel =
      dirRel === ''
        ? undefined
        : dirRel.includes('/')
          ? dirRel.slice(0, dirRel.lastIndexOf('/'))
          : '';
    const rules =
      parentRel !== undefined ? [...(dirRules.get(parentRel) ?? [])] : [];
    const ignoreRel = dirRel === '' ? '.gitignore' : `${dirRel}/.gitignore`;
    const ignoreEntry = snapshot.entries.get(ignoreRel);
    if (ignoreEntry) {
      if (ignoreEntry.kind !== 'file' || ignoreEntry.size > MAX_INPUT_BYTES) {
        return { valid: false };
      }
      const gitignoreData = snapshot.gitignores.get(ignoreRel);
      if (!gitignoreData) return { valid: false };
      ignoreInputs.push({ path: ignoreRel, digest: gitignoreData.digest });
      rules.push({
        base: dirRel,
        matcher: ignore().add(gitignoreData.text),
      });
    }
    dirRules.set(dirRel, rules);
    activeDirs.add(dirRel);
  }

  ignoreInputs.sort((a, b) => compareCodePoint(a.path, b.path));
  return {
    valid: true,
    activeDirs,
    dirRules,
    ignoreInputs,
    isExcludedByConfig,
    isIncludedByConfig,
  };
}

/**
 * Independently verify cached discovery results against a single-pass filesystem
 * snapshot without executing a second directory walk. Falls back when uncertain.
 */
export function verifyCachedDiscoveryFromSnapshot(
  snapshot: DiscoverySnapshotView,
  cached: {
    readonly files: readonly string[];
    readonly candidateFiles: readonly string[];
    readonly ignoreInputs: readonly {
      readonly path: string;
      readonly digest: string;
    }[];
    readonly include: readonly string[];
    readonly exclude: readonly string[];
  },
  options: DiscoveryOptions = {},
):
  | { verified: true; files: string[]; candidateFiles: string[] }
  | { verified: false } {
  const expectedInclude = options.include ? [...options.include] : [];
  const expectedExclude = options.exclude ? [...options.exclude] : [];
  if (
    !sameStringArray(expectedInclude, cached.include) ||
    !sameStringArray(expectedExclude, cached.exclude)
  ) {
    return { verified: false };
  }

  const collected = collectActiveDiscoveryFromSnapshot(snapshot, options);
  if (!collected.valid) return { verified: false };
  const {
    activeDirs,
    dirRules,
    ignoreInputs: observedIgnores,
    isExcludedByConfig,
    isIncludedByConfig,
  } = collected;

  if (
    observedIgnores.length !== cached.ignoreInputs.length ||
    observedIgnores.some(
      (item, index) =>
        item.path !== cached.ignoreInputs[index]?.path ||
        item.digest !== cached.ignoreInputs[index]?.digest,
    )
  ) {
    return { verified: false };
  }

  const verifiedFiles: string[] = [];
  const verifiedCandidates: string[] = [];

  for (const [relative, meta] of snapshot.entries) {
    if (meta.kind !== 'file') continue;
    const lastSlash = relative.lastIndexOf('/');
    const parentRel = lastSlash === -1 ? '' : relative.slice(0, lastSlash);
    const name = lastSlash === -1 ? relative : relative.slice(lastSlash + 1);
    if (!activeDirs.has(parentRel)) continue;
    if (isSensitiveComponent(name)) continue;

    const rules = dirRules.get(parentRel) ?? [];
    let ignoredFile = false;
    for (const rule of rules) {
      const relToBase = rule.base
        ? relative.slice(rule.base.length + 1)
        : relative;
      const result = rule.matcher.test(relToBase);
      if (result.ignored) ignoredFile = true;
      else if (result.unignored) ignoredFile = false;
    }
    if (ignoredFile || isExcludedByConfig(relative, false)) continue;

    const isRootConfig = !relative.includes('/') && candidateConfigs.has(name);
    if (!isRootConfig && !isIncludedByConfig(relative)) continue;

    if (candidatePattern.test(name) || candidateConfigs.has(name)) {
      if (meta.size > MAX_INPUT_BYTES) {
        return { verified: false };
      }
      verifiedCandidates.push(relative);
    }
    if (sourcePattern.test(name) && !name.endsWith('.d.ts')) {
      verifiedFiles.push(relative);
    }
  }

  verifiedFiles.sort();
  verifiedCandidates.sort();

  if (
    !sameStringArray(verifiedFiles, cached.files) ||
    !sameStringArray(verifiedCandidates, cached.candidateFiles)
  ) {
    return { verified: false };
  }

  return {
    verified: true,
    files: [...cached.files],
    candidateFiles: [...cached.candidateFiles],
  };
}
