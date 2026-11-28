import path from 'node:path';
import type {
  Workspace,
  WorkspaceDependency,
  WorkspacePackage,
} from './index.js';

type Evidence = Exclude<WorkspaceDependency['evidence'], 'name-match'>;

export type WorkspaceImportResolution =
  | {
      status: 'resolved';
      file: string;
      packagePath: string;
      evidence: Evidence | 'self-reference';
    }
  | { status: 'unresolved'; reason: string }
  | { status: 'not-workspace' };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function importName(
  specifier: string,
): { name: string; subpath: string } | undefined {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#') ||
    specifier.includes('\\') ||
    specifier.includes(':')
  )
    return undefined;
  const parts = specifier.split('/');
  if (parts.some((part) => !part)) return undefined;
  const count = specifier.startsWith('@') ? 2 : 1;
  if (parts.length < count || parts.slice(0, count).some((part) => !part))
    return undefined;
  const name = parts.slice(0, count).join('/');
  const subpath = parts.slice(count).join('/');
  if (
    subpath
      .split('/')
      .some((part) => part === '..' || part === '.' || part === '')
  ) {
    if (subpath) return undefined;
  }
  return { name, subpath };
}

function belongsTo(relativeFile: string, pkg: WorkspacePackage): boolean {
  return (
    pkg.relativePath === '.' || relativeFile.startsWith(`${pkg.relativePath}/`)
  );
}

/** Select Node-style conditional target order without assuming unspecified conditions. */
function conditionTarget(
  value: unknown,
  conditions: Set<string>,
): string | null | undefined {
  if (typeof value === 'string' || value === null) return value;
  if (!record(value)) return undefined;
  for (const [condition, target] of Object.entries(value)) {
    if (condition === 'default' || conditions.has(condition)) {
      const selected = conditionTarget(target, conditions);
      if (selected !== undefined) return selected;
    }
  }
  return undefined;
}

function exportTarget(
  exportsField: unknown,
  subpath: string,
  conditions: Set<string>,
): string | null | undefined {
  const key = subpath ? `./${subpath}` : '.';
  if (!record(exportsField))
    return key === '.' ? conditionTarget(exportsField, conditions) : undefined;
  const keys = Object.keys(exportsField);
  const isSubpathMap = keys.some((entry) => entry.startsWith('.'));
  if (!isSubpathMap)
    return key === '.' ? conditionTarget(exportsField, conditions) : undefined;
  if (Object.hasOwn(exportsField, key))
    return conditionTarget(exportsField[key], conditions);
  const matches = keys
    .flatMap((pattern) => {
      const star = pattern.indexOf('*');
      if (star < 0 || pattern.indexOf('*', star + 1) >= 0) return [];
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (
        !key.startsWith(prefix) ||
        !key.endsWith(suffix) ||
        key.length < prefix.length + suffix.length
      )
        return [];
      return [
        {
          pattern,
          prefix,
          suffix,
          match: key.slice(prefix.length, key.length - suffix.length),
        },
      ];
    })
    .sort(
      (a, b) =>
        b.prefix.length - a.prefix.length ||
        b.pattern.length - a.pattern.length,
    );
  if (!matches.length) return undefined;
  const match = matches[0];
  const selected = conditionTarget(exportsField[match.pattern], conditions);
  return typeof selected === 'string'
    ? selected.replaceAll('*', match.match)
    : selected;
}

function sourceCandidates(relative: string): string[] {
  const candidates: string[] = [];
  // TypeScript's extension substitution points from a JS declaration to adjacent source.
  if (relative.endsWith('.js'))
    candidates.push(
      `${relative.slice(0, -3)}.ts`,
      `${relative.slice(0, -3)}.tsx`,
    );
  else if (relative.endsWith('.mjs'))
    candidates.push(`${relative.slice(0, -4)}.mts`);
  else if (relative.endsWith('.cjs'))
    candidates.push(`${relative.slice(0, -4)}.cts`);
  candidates.push(relative);
  if (!path.posix.extname(relative)) {
    candidates.push(
      ...['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'].map(
        (extension) => relative + extension,
      ),
    );
    candidates.push(
      ...['index.ts', 'index.tsx', 'index.js', 'index.jsx'].map(
        (file) => `${relative}/${file}`,
      ),
    );
  }
  return candidates;
}

/**
 * Resolve a bare workspace import against scanner-approved file paths only.
 * This models supported package exports and explicit manifest links, not installation
 * state or execution. An unsupported/ambiguous target is reported as unresolved.
 */
export function resolveWorkspaceImport(
  workspace: Workspace,
  fromFile: string,
  specifier: string,
  knownFiles: readonly string[],
  conditions: readonly string[] = ['import', 'node'],
): WorkspaceImportResolution {
  const request = importName(specifier);
  if (!request) return { status: 'not-workspace' };
  if (
    path.posix.isAbsolute(fromFile) ||
    fromFile.split('/').some((part) => part === '..' || part === '.')
  )
    return {
      status: 'unresolved',
      reason: 'Importer path is outside the workspace',
    };
  const importer = workspace.packages
    .filter((pkg) => belongsTo(fromFile, pkg))
    .sort((a, b) => b.relativePath.length - a.relativePath.length)[0];
  if (!importer) return { status: 'not-workspace' };
  const targets = workspace.packages.filter((pkg) => pkg.name === request.name);
  if (!targets.length) return { status: 'not-workspace' };
  if (targets.length !== 1)
    return {
      status: 'unresolved',
      reason: 'Workspace package name is ambiguous',
    };
  const target = targets[0];
  const declared = importer.internalDependencies.filter(
    (dependency) =>
      dependency.name === request.name &&
      dependency.targetPath === target.relativePath &&
      dependency.evidence !== 'name-match',
  );
  const evidence =
    target === importer && target.manifest.exports !== undefined
      ? 'self-reference'
      : (declared[0]?.evidence as Evidence | undefined);
  if (!evidence)
    return {
      status: 'unresolved',
      reason: 'No explicit workspace dependency declaration',
    };
  const exportsField = target.manifest.exports;
  let targetName: unknown;
  if (exportsField !== undefined) {
    targetName = exportTarget(
      exportsField,
      request.subpath,
      new Set(conditions),
    );
    if (targetName === null)
      return {
        status: 'unresolved',
        reason: 'Package export is explicitly blocked',
      };
    if (typeof targetName !== 'string')
      return {
        status: 'unresolved',
        reason:
          'Package subpath is not exported or uses unsupported conditions',
      };
    if (!targetName.startsWith('./'))
      return {
        status: 'unresolved',
        reason: 'Package export target must start with ./',
      };
  } else if (request.subpath) {
    targetName = `./${request.subpath}`;
  } else {
    targetName =
      conditions.includes('types') && typeof target.manifest.types === 'string'
        ? target.manifest.types
        : target.manifest.main;
    if (typeof targetName !== 'string') targetName = './index.js';
  }
  const targetString = targetName as string;
  if (
    targetString.includes('\\') ||
    targetString
      .split('/')
      .some((part) => part === '..' || part === 'node_modules') ||
    path.posix.isAbsolute(targetString)
  )
    return {
      status: 'unresolved',
      reason: 'Package target escapes its package',
    };
  const packagePrefix =
    target.relativePath === '.' ? '' : `${target.relativePath}/`;
  const relative = path.posix.normalize(
    packagePrefix + targetString.replace(/^\.\//, ''),
  );
  if (
    (packagePrefix && !relative.startsWith(packagePrefix)) ||
    relative === '.' ||
    relative.startsWith('../')
  )
    return {
      status: 'unresolved',
      reason: 'Package target escapes its package',
    };
  const known = new Set(knownFiles);
  const file = sourceCandidates(relative).find((candidate) =>
    known.has(candidate),
  );
  if (!file)
    return {
      status: 'unresolved',
      reason: 'Package target is not a discovered source file',
    };
  return {
    status: 'resolved',
    file,
    packagePath: target.relativePath,
    evidence,
  };
}
