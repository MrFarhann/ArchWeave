import { realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isSensitiveComponent } from '../discovery/source-files.js';
import type { ArchitectureCheckResult } from '../rules/engine.js';
import type { RuleSeverity, RuleViolation } from '../rules/types.js';
import { isPlainObject } from '../rules/schema.js';

export const DEFAULT_BASELINE_FILE = '.archweave/baseline.json';
const MAX_BASELINE_BYTES = 4 * 1024 * 1024;

export interface BaselineEntry {
  fingerprint: string;
  ruleId: string;
  severity: Exclude<RuleSeverity, 'off'>;
  file: string;
  target?: string;
  message: string;
}

export interface ArchitectureBaseline {
  schemaVersion: 1;
  configDigest: string;
  preset?: string;
  entries: BaselineEntry[];
}

export interface BaselineCompatibility {
  compatible: boolean;
  schemaVersion: 1;
  baselineConfigDigest: string;
  currentConfigDigest: string;
  configChanged: boolean;
  warnings: string[];
}

export interface BaselineComparison {
  schemaVersion: 1;
  baselinePath?: string;
  compatibility: BaselineCompatibility;
  existing: RuleViolation[];
  new: RuleViolation[];
  resolved: BaselineEntry[];
  stale: BaselineEntry[];
  /** Unmatched baseline entries cannot be classified while analysis is incomplete. */
  unverified: BaselineEntry[];
  analysisComplete: boolean;
  summary: {
    existing: number;
    new: number;
    newErrors: number;
    newWarnings: number;
    newInfo: number;
    resolved: number;
    stale: number;
    unverified: number;
    passed: boolean;
  };
}

function validateBaselineRelativePath(relativePath: string): string {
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
      `Invalid baseline path "${relativePath}": must remain within workspace root and not target sensitive paths such as .env`,
    );
  }
  return path.posix.normalize(normalized);
}

function assertContainedPath(root: string, target: string): void {
  const rel = path.relative(root, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Baseline path escapes workspace root: ${target}`);
  }
}

async function assertNoSymlinkAncestors(
  root: string,
  targetFile: string,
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
          `Refusing to traverse symlinked or non-directory baseline parent: ${current}`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
}

export function createBaseline(
  checkResult: ArchitectureCheckResult,
): ArchitectureBaseline {
  const seen = new Set<string>();
  const entries: BaselineEntry[] = [];
  for (const violation of checkResult.violations) {
    if (seen.has(violation.fingerprint)) continue;
    seen.add(violation.fingerprint);
    entries.push({
      fingerprint: violation.fingerprint,
      ruleId: violation.ruleId,
      severity: violation.severity,
      file: violation.file,
      ...(violation.target ? { target: violation.target } : {}),
      message: violation.message,
    });
  }
  entries.sort(
    (a, b) =>
      a.fingerprint.localeCompare(b.fingerprint, 'en') ||
      a.ruleId.localeCompare(b.ruleId, 'en') ||
      a.file.localeCompare(b.file, 'en'),
  );
  return {
    schemaVersion: 1,
    configDigest: checkResult.configDigest,
    ...(checkResult.preset ? { preset: checkResult.preset } : {}),
    entries,
  };
}

export function validateBaseline(raw: unknown): ArchitectureBaseline {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid baseline: expected JSON object');
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(
      `Unsupported baseline schemaVersion "${String(raw.schemaVersion)}": expected 1`,
    );
  }
  if (typeof raw.configDigest !== 'string' || !raw.configDigest) {
    throw new Error('Invalid baseline: missing configDigest');
  }
  if (raw.preset !== undefined && typeof raw.preset !== 'string') {
    throw new Error('Invalid baseline: invalid preset');
  }
  if (!Array.isArray(raw.entries)) {
    throw new Error('Invalid baseline: expected entries array');
  }
  const entries: BaselineEntry[] = raw.entries.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid baseline entry at index ${idx}`);
    }
    if (
      typeof entry.fingerprint !== 'string' ||
      !entry.fingerprint ||
      typeof entry.ruleId !== 'string' ||
      !entry.ruleId ||
      !['info', 'warn', 'error'].includes(String(entry.severity)) ||
      typeof entry.file !== 'string' ||
      !entry.file ||
      typeof entry.message !== 'string'
    ) {
      throw new Error(`Malformed baseline entry at index ${idx}`);
    }
    if (entry.target !== undefined && typeof entry.target !== 'string') {
      throw new Error(`Invalid target in baseline entry at index ${idx}`);
    }
    return {
      fingerprint: entry.fingerprint,
      ruleId: entry.ruleId,
      severity: entry.severity as Exclude<RuleSeverity, 'off'>,
      file: entry.file,
      ...(typeof entry.target === 'string' ? { target: entry.target } : {}),
      message: entry.message,
    };
  });
  const fingerprints = new Set<string>();
  for (const entry of entries) {
    if (fingerprints.has(entry.fingerprint)) {
      throw new Error(
        `Invalid baseline: duplicate fingerprint "${entry.fingerprint}"`,
      );
    }
    fingerprints.add(entry.fingerprint);
  }
  return {
    schemaVersion: 1,
    configDigest: raw.configDigest,
    ...(typeof raw.preset === 'string' ? { preset: raw.preset } : {}),
    entries,
  };
}

export async function writeBaseline(
  directory: string,
  baseline: ArchitectureBaseline,
  baselinePath: string = DEFAULT_BASELINE_FILE,
): Promise<string> {
  const root = realpathSync.native(directory);
  const rel = validateBaselineRelativePath(baselinePath);
  const file = path.resolve(root, rel);
  assertContainedPath(root, file);
  await assertNoSymlinkAncestors(root, file);
  await mkdir(path.dirname(file), { recursive: true });
  const parentActual = realpathSync.native(path.dirname(file));
  assertContainedPath(root, parentActual);
  try {
    const existing = await lstat(file);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(
        `Refusing to overwrite symlink or non-regular baseline: ${file}`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const validated = validateBaseline(baseline);
  await writeFile(file, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return file;
}

export async function readBaseline(
  directory: string,
  baselinePath: string = DEFAULT_BASELINE_FILE,
): Promise<{ file: string; baseline: ArchitectureBaseline } | undefined> {
  const root = realpathSync.native(directory);
  const rel = validateBaselineRelativePath(baselinePath);
  const file = path.resolve(root, rel);
  assertContainedPath(root, file);
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Baseline must be a regular file: ${file}`);
    }
    if (stat.size > MAX_BASELINE_BYTES) {
      throw new Error(`Baseline exceeds 4 MiB limit: ${file}`);
    }
    const actual = realpathSync.native(file);
    assertContainedPath(root, actual);
    if (
      path.relative(root, actual).split(path.sep).some(isSensitiveComponent)
    ) {
      throw new Error(`Baseline must not target sensitive paths: ${file}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(actual, 'utf8'));
    } catch (error) {
      throw new Error(
        `Invalid JSON in baseline ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { file: actual, baseline: validateBaseline(parsed) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function compareBaseline(
  checkResult: ArchitectureCheckResult,
  baseline: ArchitectureBaseline,
  options: {
    knownFiles?: ReadonlySet<string>;
    baselinePath?: string;
    analysisComplete?: boolean;
  } = {},
): BaselineComparison {
  validateBaseline(baseline);
  const activeSet = new Set(checkResult.activeRules);
  const knownFiles = options.knownFiles;
  const analysisComplete = options.analysisComplete ?? true;
  const baselineByFingerprint = new Map(
    baseline.entries.map((entry) => [entry.fingerprint, entry]),
  );
  const matchedFingerprints = new Set<string>();

  const existing: RuleViolation[] = [];
  const introduced: RuleViolation[] = [];
  for (const violation of checkResult.violations) {
    const entry = baselineByFingerprint.get(violation.fingerprint);
    if (
      entry &&
      !matchedFingerprints.has(violation.fingerprint) &&
      entry.ruleId === violation.ruleId &&
      entry.file === violation.file &&
      entry.target === violation.target &&
      entry.severity === violation.severity
    ) {
      matchedFingerprints.add(violation.fingerprint);
      existing.push(violation);
    } else {
      introduced.push(violation);
    }
  }

  const resolved: BaselineEntry[] = [];
  const stale: BaselineEntry[] = [];
  const unverified: BaselineEntry[] = [];
  for (const entry of baseline.entries) {
    if (matchedFingerprints.has(entry.fingerprint)) continue;
    if (!analysisComplete) {
      unverified.push(entry);
      continue;
    }
    const ruleActive = activeSet.has(entry.ruleId);
    const fileStillPresent =
      !knownFiles ||
      knownFiles.has(entry.file) ||
      [...knownFiles].some((f) => f.startsWith(`${entry.file}/`));
    if (ruleActive && fileStillPresent) {
      resolved.push(entry);
    } else {
      stale.push(entry);
    }
  }

  const configChanged = baseline.configDigest !== checkResult.configDigest;
  const warnings: string[] = [];
  if (configChanged) {
    warnings.push(
      `Configuration digest changed (${baseline.configDigest} -> ${checkResult.configDigest}); review stale or newly matched violations.`,
    );
  }
  if (stale.length > 0) {
    warnings.push(
      `${stale.length} baseline entry(s) reference inactive rules or deleted files.`,
    );
  }
  if (!analysisComplete)
    warnings.push(
      'Analysis is incomplete; unmatched baseline entries cannot be classified as resolved or stale.',
    );

  const newErrors = introduced.filter((v) => v.severity === 'error').length;
  const newWarnings = introduced.filter((v) => v.severity === 'warn').length;
  const newInfo = introduced.filter((v) => v.severity === 'info').length;

  return {
    schemaVersion: 1,
    ...(options.baselinePath ? { baselinePath: options.baselinePath } : {}),
    compatibility: {
      compatible: !configChanged,
      schemaVersion: 1,
      baselineConfigDigest: baseline.configDigest,
      currentConfigDigest: checkResult.configDigest,
      configChanged,
      warnings,
    },
    existing,
    new: introduced,
    resolved,
    stale,
    unverified,
    analysisComplete,
    summary: {
      existing: existing.length,
      new: introduced.length,
      newErrors,
      newWarnings,
      newInfo,
      resolved: resolved.length,
      stale: stale.length,
      unverified: unverified.length,
      passed: newErrors === 0 && !configChanged && analysisComplete,
    },
  };
}
