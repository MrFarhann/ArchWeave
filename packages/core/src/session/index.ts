import { realpathSync } from 'node:fs';
import {
  checkWorkspace,
  type CheckWorkspaceOptions,
  type WorkspaceCheckReport,
} from '../analysis-service.js';

export interface AnalysisSessionSnapshot {
  readonly report: WorkspaceCheckReport;
  /** Cached results are explicitly unverified until refresh. */
  readonly freshness: 'freshly-analyzed' | 'not-verified';
  readonly analyzedAt: string;
  readonly complete: boolean;
}

/** A caller-owned, read-only workspace session; refresh is a full scan. */
export class AnalysisSession {
  readonly root: string;
  readonly #options: CheckWorkspaceOptions;
  #snapshot?: AnalysisSessionSnapshot;
  #inFlight?: Promise<AnalysisSessionSnapshot>;

  constructor(root: string, options: CheckWorkspaceOptions = {}) {
    this.root = realpathSync.native(root);
    this.#options = options;
  }

  /** Full refresh; concurrent callers share the same in-flight analysis. */
  refresh(): Promise<AnalysisSessionSnapshot> {
    if (this.#inFlight) return this.#inFlight;
    const work = (async () => {
      let report: WorkspaceCheckReport;
      try {
        report = await checkWorkspace(this.root, this.#options);
      } catch (error) {
        this.#snapshot = undefined;
        throw error;
      }
      const snapshot: AnalysisSessionSnapshot = {
        report,
        analyzedAt: new Date().toISOString(),
        freshness: 'freshly-analyzed',
        complete: !report.analysis.diagnostics.some(
          (diagnostic) => diagnostic.category === 'incomplete',
        ),
      };
      this.#snapshot = snapshot;
      return snapshot;
    })();
    this.#inFlight = work;
    const clearInFlight = () => {
      if (this.#inFlight === work) this.#inFlight = undefined;
    };
    void work.then(clearInFlight, clearInFlight);
    return work;
  }

  /** Reuses a previous scan without asserting it still reflects disk state. */
  async getSnapshot(): Promise<AnalysisSessionSnapshot> {
    if (this.#inFlight) return this.#inFlight;
    if (!this.#snapshot) return this.refresh();
    return { ...this.#snapshot, freshness: 'not-verified' };
  }
}
