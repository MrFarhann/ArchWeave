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
