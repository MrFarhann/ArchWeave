import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import {
  checkWorkspace,
  type CheckWorkspaceHints,
  type CheckWorkspaceOptions,
  type WorkspaceCheckReport,
} from '../analysis-service.js';
import {
  buildCacheGenerationPayload,
  buildPersistentCacheReport,
  fingerprintWorkspace,
  loadPersistentCache,
  publishPersistentCache,
  stripTransientFingerprintTexts,
  UnsafeCachePathError,
  verifyAndPlanCacheReuse,
  type DiscoveryFingerprint,
  type PersistentCacheReport,
  type VerifiedCachePlan,
} from '../cache/index.js';
import {
  computeConfigDigest,
  CONFIG_FILE,
  readProjectConfig,
  type ProjectConfig,
} from '../config/index.js';
import {
  computeAdapterCompatibility,
  type PersistentCacheStatus,
} from '../cache/types.js';
import { planInvalidation } from '../indexing/index.js';
import { InputTracker, type AnalysisInputManifest } from '../input-tracking.js';
import {
  CompilerSourceCache,
  isSafeModuleText,
} from '../parser/source-cache.js';
import type { TimingCollector } from '../performance.js';
import type {
  AnalysisProgressCallback,
  AnalysisProgressEvent,
} from '../contracts/index.js';
import { emitProgress } from '../progress.js';
import { createDefaultRuleRegistry } from '../rules/index.js';

export type {
  AnalysisInput,
  AnalysisInputManifest,
} from '../input-tracking.js';

export interface AnalysisSessionSnapshot {
  readonly report: WorkspaceCheckReport;
  /** Freshness is verified at a point in time, not a filesystem lock. */
  readonly freshness: 'freshly-analyzed' | 'fresh' | 'not-verified';
  readonly analyzedAt: string;
  readonly complete: boolean;
  /** Available only when this generation passed point-in-time verification. */
  readonly inputManifest?: AnalysisInputManifest;
  readonly execution: AnalysisExecution;
  readonly persistentCache: PersistentCacheReport;
}

/** Bounded summary that contains no references to cached report objects. */
export interface AnalysisSessionOverview {
  readonly freshness: AnalysisSessionSnapshot['freshness'];
  readonly analyzedAt: string;
  readonly complete: boolean;
  readonly execution: AnalysisExecution;
  readonly persistentCache: PersistentCacheReport;
  readonly root: string;
  readonly files: number;
  readonly symbols: number;
  readonly dependencies: number;
  readonly packages: number;
  readonly violations: WorkspaceCheckReport['check']['summary'];
  readonly diagnostics: number;
}

/** Counts refer to discovered source files, not compiler-host invocations. */
export interface AnalysisExecution {
  readonly analysisMode: 'full' | 'incremental' | 'reused';
  readonly totalFiles: number;
  readonly reusedFiles: number;
  readonly reparsedFiles: number;
  readonly reanalyzedFiles: number;
  /** Eligible previous programs supplied to TypeScript, not internal reuse counts. */
  readonly programReuseAttempts: number;
  readonly invalidatedFiles: number;
  readonly fallbackReasons: readonly string[];
  readonly analysisGeneration: string | null;
}

export interface AnalysisSessionOptions {
  /** Caller attests that supplied registries, their callbacks, and their inputs are stable for the lifetime of this session. */
  readonly registriesAreStable?: boolean;
  /** Enable persistent cache load and publication under .archweave/cache (default: true when verified). */
  readonly persistentCache?: boolean;
  /** Optional progress callback for session-initiated analyses. */
  readonly onProgress?: AnalysisProgressCallback;
}

export interface SessionRefreshOptions {
  /** Bypass prior persistent cache reuse and rebuild fresh cache records. */
  readonly forceFullRebuild?: boolean;
  /** Optional progress callback for this refresh operation. */
  readonly onProgress?: AnalysisProgressCallback;
}

export interface SessionQueryOptions {
  /** Optional progress callback when this query checks freshness or refreshes analysis. */
  readonly onProgress?: AnalysisProgressCallback;
}

// Reports are mutable public data. Never hand out the private cached object:
// callers may otherwise change a later result while its filesystem digest still
// matches. Cloning per caller also isolates simultaneous refresh consumers.
function copySnapshot(
  snapshot: AnalysisSessionSnapshot,
  timings?: TimingCollector,
): AnalysisSessionSnapshot {
  const copy = timings
    ? timings.measure('reportCloning', () => structuredClone(snapshot))
    : structuredClone(snapshot);
  if (copy.inputManifest) {
    for (const input of copy.inputManifest.inputs) {
      Object.freeze(input.owners);
      Object.freeze(input);
    }
    Object.freeze(copy.inputManifest.inputs);
    Object.freeze(copy.inputManifest.discoveredFiles);
    Object.freeze(copy.inputManifest.capabilities);
    Object.freeze(copy.inputManifest.limitations);
    Object.freeze(copy.inputManifest);
  }
  return copy;
}

function copyPersistentCacheReport(
  cache: PersistentCacheReport,
): PersistentCacheReport {
  return {
    ...cache,
    reusedRecords: [...cache.reusedRecords],
    invalidatedRecords: [...cache.invalidatedRecords],
    recomputedRecords: [...cache.recomputedRecords],
    fallbackReasons: [...cache.fallbackReasons],
  };
}

/** A caller-owned, read-only workspace session backed by verified in-memory and persistent cache. */
export class AnalysisSession {
  readonly root: string;
  readonly #options: CheckWorkspaceOptions;
  readonly #registriesAreStable: boolean;
  readonly #persistentCacheEnabled: boolean;
  readonly #sessionProgressCallbacks: ReadonlySet<AnalysisProgressCallback>;
  #snapshot?: AnalysisSessionSnapshot;
  #fingerprint?: DiscoveryFingerprint;
  #sourceCache?: CompilerSourceCache;
  #tracker?: InputTracker;
  #inFlight?: Promise<AnalysisSessionSnapshot>;
  #inFlightProgressCallbacks?: Set<AnalysisProgressCallback>;

  constructor(
    root: string,
    options: CheckWorkspaceOptions = {},
    sessionOptions: AnalysisSessionOptions = {},
  ) {
    this.root = realpathSync.native(root);
    const { onProgress: optionsProgress, ...restOptions } = options;
    this.#options = { ...restOptions };
    const sessionCallbacks = new Set<AnalysisProgressCallback>();
    if (optionsProgress) sessionCallbacks.add(optionsProgress);
    if (sessionOptions.onProgress)
      sessionCallbacks.add(sessionOptions.onProgress);
    this.#sessionProgressCallbacks = sessionCallbacks;
    this.#registriesAreStable =
      (!options.adapterRegistry && !options.ruleRegistry) ||
      sessionOptions.registriesAreStable === true;
    this.#persistentCacheEnabled =
      this.#registriesAreStable && sessionOptions.persistentCache !== false;
  }

  #emitProgress(
    event: AnalysisProgressEvent,
    extraCallbacks?: ReadonlySet<AnalysisProgressCallback>,
  ): void {
    const combined = new Set<AnalysisProgressCallback>(
      this.#sessionProgressCallbacks,
    );
    if (extraCallbacks) {
      for (const callback of extraCallbacks) combined.add(callback);
    }
    for (const callback of combined) {
      emitProgress(callback, event);
    }
  }

  #attachInFlightProgress(onProgress?: AnalysisProgressCallback): () => void {
    if (
      !onProgress ||
      this.#sessionProgressCallbacks.has(onProgress) ||
      !this.#inFlightProgressCallbacks ||
      this.#inFlightProgressCallbacks.has(onProgress)
    ) {
      return () => {};
    }
    const target = this.#inFlightProgressCallbacks;
    target.add(onProgress);
    return () => {
      target.delete(onProgress);
    };
  }

  /** Refresh changed inputs; concurrent callers share one generation. */
  refresh(
    options: SessionRefreshOptions = {},
  ): Promise<AnalysisSessionSnapshot> {
    return this.refreshWithFingerprint(
      undefined,
      options.forceFullRebuild === true,
      options.onProgress,
    ).then((snapshot) => copySnapshot(snapshot, this.#options.timings));
  }

  private refreshWithFingerprint(
    sampled?: DiscoveryFingerprint,
    forceFullRebuild = false,
    onProgress?: AnalysisProgressCallback,
  ): Promise<AnalysisSessionSnapshot> {
    const timings = this.#options.timings;
    if (this.#inFlight) {
      const detach = this.#attachInFlightProgress(onProgress);
      return this.#inFlight.finally(detach);
    }
    const inFlightSubscribers = new Set<AnalysisProgressCallback>();
    if (onProgress && !this.#sessionProgressCallbacks.has(onProgress)) {
      inFlightSubscribers.add(onProgress);
    }
    this.#inFlightProgressCallbacks = inFlightSubscribers;
    const emit = (event: AnalysisProgressEvent) =>
      this.#emitProgress(event, this.#inFlightProgressCallbacks);

    let before: DiscoveryFingerprint | undefined;
    let tracker: InputTracker;
    let previous: AnalysisSessionSnapshot | undefined;
    let plan: ReturnType<typeof planInvalidation> | undefined;
    const fallbackReasons: string[] = [];
    let incremental = false;
    let sourceCache: CompilerSourceCache;

    try {
      emit({
        type: 'stage-start',
        stage: 'input-tracking',
        message: 'Fingerprinting workspace inputs',
      });
      const sample = () =>
        fingerprintWorkspace(this.root, this.#fingerprint, {
          retainTexts: true,
        });
      before =
        sampled ??
        (timings ? timings.measure('discoveryFingerprint', sample) : sample());
      tracker = new InputTracker(this.root);
      previous = forceFullRebuild ? undefined : this.#snapshot;
      const previousFingerprint = forceFullRebuild
        ? undefined
        : this.#fingerprint;
      const resample = () =>
        forceFullRebuild ? undefined : this.#tracker?.resample();
      const observed = timings
        ? timings.measure('inputResampling', resample)
        : resample();
      const verify = (input: InputTracker) =>
        timings
          ? timings.measure('trackedInputVerification', () => input.verify())
          : input.verify();
      if (
        previous &&
        previousFingerprint &&
        before &&
        observed &&
        verify(observed) &&
        previous.inputManifest
      ) {
        const currentManifest = observed.manifest('', before.digest);
        const combine = (
          discovery: DiscoveryFingerprint,
          manifest: AnalysisInputManifest,
        ) => {
          const entries = new Map<string, string | null>(discovery.entries);
          for (const input of manifest.inputs) {
            const tracked = JSON.stringify([
              input.kind,
              input.state,
              input.fingerprint,
            ]);
            entries.set(
              input.path,
              JSON.stringify([entries.get(input.path) ?? null, tracked]),
            );
          }
          return [...entries].map(([file, digest]) => ({ path: file, digest }));
        };
        const dependencies = [
          ...previous.report.analysis.edges.flatMap((edge) =>
            edge.to ? [{ from: edge.from, to: edge.to }] : [],
          ),
          ...previous.inputManifest.inputs.flatMap((input) =>
            input.owners.map((owner) => ({ from: owner, to: input.path })),
          ),
        ];
        plan = planInvalidation({
          previous: combine(previousFingerprint, previous.inputManifest),
          current: combine(before, currentManifest),
          dependencies,
          complete: true,
        });
        if (plan.added.length || plan.removed.length)
          fallbackReasons.push('Input added, deleted, or renamed');
        const known = new Set(previous.report.analysis.files);
        if (plan.changed.some((file) => !known.has(file)))
          fallbackReasons.push(
            'Configuration, resolution probe, or other non-source input changed',
          );
        if (
          plan.changed.some(
            (file) =>
              known.has(file) &&
              (!this.#sourceCache?.isSafeModule(path.join(this.root, file)) ||
                !isSafeModuleText(file, before?.changedText.get(file) ?? '')),
          )
        )
          fallbackReasons.push('Global or unsupported source change');
        if (!plan.changed.length)
          fallbackReasons.push('No supported source modification identified');
      } else if (previous) {
        fallbackReasons.push(
          'Previous generation or current inputs could not be verified',
        );
      }
      incremental =
        !!plan &&
        fallbackReasons.length === 0 &&
        !!this.#sourceCache &&
        !forceFullRebuild;
      sourceCache = new CompilerSourceCache(
        incremental ? this.#sourceCache : undefined,
      );
      emit({
        type: 'stage-complete',
        stage: 'input-tracking',
        message: 'Prepared workspace input verification',
      });
    } catch (error) {
      this.#inFlightProgressCallbacks = undefined;
      throw error;
    }

    const verify = (input: InputTracker) =>
      timings
        ? timings.measure('trackedInputVerification', () => input.verify())
        : input.verify();

    const work = (async () => {
      let after: DiscoveryFingerprint | undefined;
      try {
        const ruleRegistry =
          this.#options.ruleRegistry ??
          createDefaultRuleRegistry(this.#options.adapterRegistry);
        const configFile = (this.#options.configFile ?? CONFIG_FILE)
          .trim()
          .replaceAll('\\', '/');
        const config = await readProjectConfig(this.root, {
          ...(this.#options.configFile
            ? { configFile: this.#options.configFile }
            : {}),
          ruleRegistry,
        });
        const effectiveConfig: ProjectConfig = this.#options.preset
          ? {
              ...(config ?? { schemaVersion: 1 }),
              architecture: {
                ...(config?.architecture ?? {}),
                preset: this.#options.preset,
              },
            }
          : (config ?? { schemaVersion: 1 });
        const configDigest = computeConfigDigest(effectiveConfig);
        const adapterCompatibility = computeAdapterCompatibility(
          this.#options.adapterRegistry,
          ruleRegistry,
        );

        let cachePlan: VerifiedCachePlan | undefined;
        let cacheSizeBytes = 0;
        const extraCacheFallbackReasons: string[] = [];
        let overrideStatus: PersistentCacheStatus | undefined;

        if (this.#persistentCacheEnabled && !previous && !forceFullRebuild) {
          emit({
            type: 'stage-start',
            stage: 'cache-verification',
            message: 'Verifying persistent analysis cache',
          });
          const loadCache = async () => {
            const loaded = await loadPersistentCache(this.root, {
              configFile,
              configDigest,
              adapterCompatibility,
            });
            return verifyAndPlanCacheReuse({
              root: this.root,
              loadResult: loaded,
              snapshot: before,
              config,
            });
          };
          cachePlan = timings
            ? await timings.measure('persistentCacheLoad', loadCache)
            : await loadCache();
          cacheSizeBytes = cachePlan.loadResult.cacheSizeBytes;
          if (cachePlan.cacheStatus === 'unsafe') {
            overrideStatus = 'unsafe';
          }
          emit({
            type: 'stage-complete',
            stage: 'cache-verification',
            message: `Persistent cache: ${cachePlan.cacheStatus}`,
          });
        } else if (forceFullRebuild) {
          extraCacheFallbackReasons.push('Forced index rebuild');
        }

        const capturedGroups = new Map<string, readonly string[]>();
        const hints: CheckWorkspaceHints = {
          ...(cachePlan?.verifiedDiscovery
            ? { verifiedDiscovery: cachePlan.verifiedDiscovery }
            : {}),
          ...(cachePlan?.verifiedWorkspace
            ? { verifiedWorkspace: cachePlan.verifiedWorkspace }
            : {}),
          compilerContextHints: {
            ...(before?.texts ? { preverifiedFiles: before.texts } : {}),
            ...(cachePlan?.verifiedCompilerConfigs
              ? { verifiedCompilerConfigs: cachePlan.verifiedCompilerConfigs }
              : {}),
          },
          onCompilerGroups: (groups) => {
            for (const [key, files] of groups) {
              capturedGroups.set(key, files);
            }
          },
        };

        const report = await checkWorkspace(
          this.root,
          {
            ...this.#options,
            onProgress: emit,
          },
          tracker,
          sourceCache,
          hints,
        );

        emit({
          type: 'stage-start',
          stage: 'freshness-verification',
          message: 'Verifying post-analysis workspace freshness',
        });
        after = timings
          ? timings.measure('discoveryFingerprint', () =>
              fingerprintWorkspace(this.root, undefined, {
                retainTexts: false,
              }),
            )
          : fingerprintWorkspace(this.root, undefined, { retainTexts: false });

        const verified =
          this.#registriesAreStable &&
          before !== undefined &&
          after !== undefined &&
          before.digest === after.digest &&
          verify(tracker);
        emit({
          type: 'stage-complete',
          stage: 'freshness-verification',
          message: verified
            ? 'Verified post-analysis freshness'
            : 'Workspace freshness not verified',
        });
        const inventory =
          verified && after
            ? {
                ...tracker.manifest('', after.digest),
                discoveredFiles: [...report.analysis.files],
              }
            : undefined;
        const inputManifest = inventory
          ? {
              ...inventory,
              analysisGeneration: createHash('sha256')
                .update(
                  timings
                    ? timings.measure('reportSerialization', () =>
                        JSON.stringify({ report, inventory }),
                      )
                    : JSON.stringify({ report, inventory }),
                )
                .digest('hex'),
            }
          : undefined;
        const execution: AnalysisExecution = {
          analysisMode:
            incremental && sourceCache.reusedFiles > 0 ? 'incremental' : 'full',
          totalFiles: report.analysis.files.length,
          reusedFiles: sourceCache.reusedFiles,
          reparsedFiles: sourceCache.reparsedFiles,
          reanalyzedFiles: sourceCache.reanalyzedFiles,
          programReuseAttempts: sourceCache.programReuseAttempts,
          invalidatedFiles: plan
            ? plan.invalidated.filter(
                (file) =>
                  report.analysis.files.includes(file) ||
                  previous?.report.analysis.files.includes(file),
              ).length
            : report.analysis.files.length,
          fallbackReasons,
          analysisGeneration: inputManifest?.analysisGeneration ?? null,
        };

        const analyzedAt = new Date().toISOString();
        const generationAlreadyPublished =
          cachePlan?.cacheStatus === 'hit' &&
          cachePlan.loadResult.state === 'loaded' &&
          inputManifest?.analysisGeneration ===
            cachePlan.loadResult.record.generationId &&
          cachePlan.loadResult.metadata.latestGenerationId ===
            inputManifest.analysisGeneration;
        if (
          verified &&
          before &&
          inputManifest &&
          this.#persistentCacheEnabled &&
          overrideStatus !== 'unsafe' &&
          !generationAlreadyPublished
        ) {
          emit({
            type: 'stage-start',
            stage: 'snapshot-publication',
            message: 'Publishing persistent cache generation',
          });
          try {
            const payload = buildCacheGenerationPayload({
              root: this.root,
              analysis: report.analysis,
              workspace: report.workspace,
              snapshot: before,
              inputManifest,
              configFile,
              configDigest,
              configPresent: config !== undefined,
              include: effectiveConfig.include ?? [],
              exclude: effectiveConfig.exclude ?? [],
              adapterCompatibility,
              compilerGroups: capturedGroups,
              violationCount: report.check.violations.length,
              createdAt: analyzedAt,
            });
            const published = timings
              ? await timings.measure('persistentCachePublish', () =>
                  publishPersistentCache(this.root, payload),
                )
              : await publishPersistentCache(this.root, payload);
            if (published.published) {
              cacheSizeBytes = published.cacheSizeBytes;
            } else if (published.reason) {
              extraCacheFallbackReasons.push(published.reason);
            }
          } catch (error) {
            if (error instanceof UnsafeCachePathError) {
              overrideStatus = 'unsafe';
              extraCacheFallbackReasons.push(error.message);
            } else {
              extraCacheFallbackReasons.push(
                `Persistent cache write skipped: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          } finally {
            emit({
              type: 'stage-complete',
              stage: 'snapshot-publication',
              message:
                overrideStatus === 'unsafe'
                  ? 'Skipped unsafe persistent cache target'
                  : 'Published persistent cache generation',
            });
          }
        }

        const persistentCache = buildPersistentCacheReport({
          enabled: this.#persistentCacheEnabled,
          plan: cachePlan,
          cacheSizeBytes,
          analysisGeneration: execution.analysisGeneration,
          analysisMode: execution.analysisMode,
          totalDiscoveredFiles: report.analysis.files.length,
          extraFallbackReasons: [
            ...fallbackReasons,
            ...extraCacheFallbackReasons,
          ],
          overrideStatus:
            overrideStatus ??
            (!this.#registriesAreStable
              ? 'unverified'
              : !this.#persistentCacheEnabled
                ? 'disabled'
                : undefined),
        });

        const snapshot: AnalysisSessionSnapshot = {
          report,
          execution,
          persistentCache,
          analyzedAt,
          freshness: verified ? 'freshly-analyzed' : 'not-verified',
          complete: !report.analysis.diagnostics.some(
            (diagnostic) => diagnostic.category === 'incomplete',
          ),
          ...(inputManifest ? { inputManifest } : {}),
        };
        this.#snapshot = snapshot;
        this.#fingerprint =
          verified && after ? stripTransientFingerprintTexts(after) : undefined;
        this.#tracker = verified ? tracker : undefined;
        this.#sourceCache = verified ? sourceCache : undefined;
        return snapshot;
      } catch (error) {
        this.#snapshot = undefined;
        this.#fingerprint = undefined;
        this.#tracker = undefined;
        this.#sourceCache = undefined;
        throw error;
      } finally {
        if (before) stripTransientFingerprintTexts(before);
        if (after) stripTransientFingerprintTexts(after);
      }
    })();
    this.#inFlight = work;
    const clearInFlight = () => {
      if (this.#inFlight === work) {
        this.#inFlight = undefined;
        this.#inFlightProgressCallbacks = undefined;
      }
    };
    void work.then(clearInFlight, clearInFlight);
    return work;
  }

  /** Verify cached inputs; a changed or unverifiable cache triggers a full scan. */
  async getSnapshot(
    options: SessionQueryOptions = {},
  ): Promise<AnalysisSessionSnapshot> {
    return copySnapshot(
      await this.getInternalSnapshot(options.onProgress),
      this.#options.timings,
    );
  }

  /** Verify freshness and return only overview values, without exposing cached data. */
  async getOverview(
    options: SessionQueryOptions = {},
  ): Promise<AnalysisSessionOverview> {
    const snapshot = await this.getInternalSnapshot(options.onProgress);
    const { analysis, check } = snapshot.report;
    return {
      freshness: snapshot.freshness,
      analyzedAt: snapshot.analyzedAt,
      complete: snapshot.complete,
      execution: {
        ...snapshot.execution,
        fallbackReasons: [...snapshot.execution.fallbackReasons],
      },
      persistentCache: copyPersistentCacheReport(snapshot.persistentCache),
      root: analysis.root,
      files: analysis.files.length,
      symbols: analysis.symbols.length,
      dependencies: analysis.edges.length,
      packages: analysis.workspace.packages.length,
      violations: {
        ...check.summary,
        passed: snapshot.complete && check.summary.passed,
      },
      diagnostics: analysis.diagnostics.length,
    };
  }

  private async getInternalSnapshot(
    onProgress?: AnalysisProgressCallback,
  ): Promise<AnalysisSessionSnapshot> {
    const timings = this.#options.timings;
    if (this.#inFlight) {
      const detach = this.#attachInFlightProgress(onProgress);
      return this.#inFlight.finally(detach);
    }
    if (this.#snapshot && this.#fingerprint) {
      const tracker = this.#tracker;
      const localCallbacks = onProgress ? new Set([onProgress]) : undefined;
      this.#emitProgress(
        {
          type: 'stage-start',
          stage: 'freshness-verification',
          message: 'Verifying cached snapshot freshness',
        },
        localCallbacks,
      );
      const sample = () =>
        fingerprintWorkspace(this.root, this.#fingerprint, {
          retainTexts: true,
        });
      const current = timings
        ? timings.measure('discoveryFingerprint', sample)
        : sample();
      const verifiedReuse =
        current !== undefined &&
        current.digest === this.#fingerprint.digest &&
        tracker &&
        (timings
          ? timings.measure('trackedInputVerification', () => tracker.verify())
          : tracker.verify());
      this.#emitProgress(
        {
          type: 'stage-complete',
          stage: 'freshness-verification',
          message: verifiedReuse
            ? 'Verified in-memory snapshot is fresh'
            : 'Workspace changes detected; refreshing analysis',
        },
        localCallbacks,
      );
      if (verifiedReuse && current) {
        stripTransientFingerprintTexts(current);
        return {
          ...this.#snapshot,
          freshness: 'fresh',
          execution: {
            ...this.#snapshot.execution,
            analysisMode: 'reused',
            reusedFiles: 0,
            reparsedFiles: 0,
            reanalyzedFiles: 0,
            programReuseAttempts: 0,
            invalidatedFiles: 0,
            fallbackReasons: [],
          },
          persistentCache: {
            ...this.#snapshot.persistentCache,
            hit: true,
            analysisMode: 'reused',
            reusedRecords: [
              ...new Set([
                ...this.#snapshot.persistentCache.reusedRecords,
                'in-memory-snapshot',
              ]),
            ],
            invalidatedRecords: [],
            recomputedRecords: [],
            reusedInputCount: this.#snapshot.execution.totalFiles,
            invalidatedInputCount: 0,
            recomputedInputCount: 0,
            fallbackReasons: [],
          },
        };
      }
      if (current)
        return this.refreshWithFingerprint(current, false, onProgress);
    }
    return this.refreshWithFingerprint(undefined, false, onProgress);
  }
}
