import type {
  AnalysisProgressCallback,
  AnalysisProgressEvent,
} from './contracts/index.js';

/** Safely deliver a progress event without letting callback errors abort analysis. */
export function emitProgress(
  callback: AnalysisProgressCallback | undefined,
  event: AnalysisProgressEvent,
): void {
  if (!callback) return;
  try {
    callback(event);
  } catch {
    // Progress callbacks must never alter or fail analysis.
  }
}

/** Return an emission step size that keeps bounded incremental progress updates. */
export function progressStep(total: number, maxUpdates = 20): number {
  if (total <= 0) return 1;
  return Math.max(1, Math.ceil(total / maxUpdates));
}
