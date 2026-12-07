import type { PersistentCacheReport } from '@archweave/core';

export interface HumanSection {
  readonly title: string;
  readonly rows?: readonly (readonly [string, string | number])[];
  readonly lines?: readonly string[];
}

export function formatHumanReport(
  title: string,
  sections: readonly HumanSection[],
  footerHints: readonly string[] = [],
): string {
  const output: string[] = [`ArchWeave · ${title}`];
  const labelWidth = Math.max(
    18,
    ...sections.flatMap((section) =>
      (section.rows ?? []).map(([label]) => label.length + 1),
    ),
  );
  for (const section of sections) {
    const hasRows = Boolean(section.rows?.length);
    const hasLines = Boolean(section.lines?.length);
    if (!hasRows && !hasLines) continue;
    output.push('', section.title);
    for (const [label, value] of section.rows ?? []) {
      const prefix = `${label}:`.padEnd(labelWidth + 2, ' ');
      output.push(`  ${prefix}${String(value)}`);
    }
    for (const line of section.lines ?? []) {
      output.push(`  ${line}`);
    }
  }
  if (footerHints.length > 0) {
    output.push('');
    for (const hint of footerHints) {
      output.push(`Hint: ${hint}`);
    }
  }
  return output.join('\n');
}

export function formatCacheLine(cache: PersistentCacheReport): string {
  return `${cache.status} (hit=${cache.hit}, compatible=${cache.compatible}, ${cache.cacheSizeBytes} B, reused=${cache.reusedInputCount}, recomputed=${cache.recomputedInputCount})`;
}

export function formatViolationLine(
  violation: {
    readonly severity: string;
    readonly ruleId: string;
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly message: string;
  },
  prefix = '',
): string {
  const tag = prefix
    ? `[${prefix} ${violation.severity.toUpperCase()}]`
    : `[${violation.severity.toUpperCase()}]`;
  return `${tag} ${violation.ruleId} ${violation.file}:${violation.line}:${violation.column} — ${violation.message}`;
}
