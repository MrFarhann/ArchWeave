import { createHash } from 'node:crypto';
import type { RuleDraftViolation } from './types.js';

/**
 * Compute a deterministic fingerprint independent of source line/column numbers
 * and machine-specific paths. Duplicate violations in the same file with identical
 * target/specifier tuples are disambiguated deterministically by occurrence index.
 */
export function computeViolationIdentityParts(
  ruleId: string,
  draft: RuleDraftViolation,
): string[] {
  return [
    ruleId,
    draft.file,
    draft.target ?? '',
    draft.evidence.specifier ?? '',
    draft.evidence.edgeKind ?? '',
    draft.fingerprintKey ?? '',
  ];
}

export function computeViolationFingerprint(
  ruleId: string,
  draft: RuleDraftViolation,
  occurrence = 0,
): string {
  const payload = JSON.stringify([
    ...computeViolationIdentityParts(ruleId, draft),
    occurrence,
  ]);
  return `viol:${createHash('sha256').update(payload).digest('hex').slice(0, 32)}`;
}
