# ADR 0006: Versioned Persistent Analysis Cache and Trust Model

## Status

Accepted (Phase 4.4 preview)

## Context

Prior phases introduced bounded point-in-time session verification (`DiscoveryFingerprint`), an explicitly incomplete `AnalysisInputManifest`, a reverse-dependency invalidation planner, and single-process incremental compiler reuse (`oldProgram`). However, every new CLI invocation or restarted `AnalysisSession` started completely cold: rediscovering workspace source files, re-probing workspace manifests and compiler configuration groups, and losing track of cross-process input generation history.

At the same time, persisted files in `.archweave/cache/` reside on the local workspace filesystem and may be stale, incomplete, corrupted, concurrently written, symlinked outside the repository, or intentionally modified by an attacker or untrusted tool attempting to suppress architecture rule violations.

## Decision

1. **Filesystem Storage Layout under `.archweave/cache/`**:
   Store versioned persistent cache state strictly within canonical `.archweave/cache/`:
   - `metadata.json`: header metadata (`schemaVersion: 1`, `workspaceId`, `analyzerVersion`, `typescriptVersion`, `graphSchemaVersion: 1`, `latestGenerationId`, `updatedAt`, and bounded generation summaries).
   - `generations/<generationId>.json`: self-contained generation records (`MAX_CACHE_RETAINED_GENERATIONS = 5`), bounded by `2 MiB` metadata, `32 MiB` per generation, `64 MiB` aggregate cache storage, and `256` directory entries.
   - Lock-coordinated (`.publish.lock`, 30 s stale timeout) atomic publication via temporary files (`.tmp-<pid>-<uuid>`, 60 s stale cleanup) and `fs.rename` with transient Windows retry handling.

2. **Untrusted Cache Trust Model (`recompute-semantic-and-architecture`)**:
   All persisted cache content is treated as untrusted input. Matching SHA-256 `payloadDigest` checksums detect accidental corruption and truncation only; they never prove authenticity or authorize bypassing architecture rules.
   - **Independently Verified & Reusable Across Processes**:
     - Header compatibility (`workspaceId`, `schemaVersion`, `analyzerVersion`, `typescriptVersion`, `graphSchemaVersion`, `configDigest`, `adapterCompatibility` covering adapters and rules).
     - `discovery-inventory`: file list, candidate files, and ignore inputs re-verified against a live single-pass `fingerprintWorkspace` walk (`include`, `exclude`, `.gitignore`), skipping duplicate `discoverSourceFiles()` walks when identical.
     - `workspace-layout`: manifest digests verified against live manifests and reconstructed from already-verified directories (`discoverWorkspaceFromKnownDirectories`), skipping redundant directory walks.
     - `compiler-config-mapping`: `tsconfig.json`/`jsconfig.json` path digests and file-to-config assignments verified in memory, eliminating per-file upward TypeScript `fileExists` probing.
     - `input-manifest` and `source-fingerprints`: re-verified against live disk hashes (reusing in-pass cryptographic `trackerDigest` values computed safely by `fingerprintWorkspace` without following symlinks, and directly re-probing external/declaration/negative-probe paths via `verifyPersistedManifestInputs`).
   - **Always Recomputed Across Processes (Never Trusted from Disk)**:
     - Live TypeScript `Program`, `TypeChecker`, and `SourceFile` instances (never serialized).
     - `parsed-syntax`, `module-resolutions`, `semantic-references`, `graph-relationships`, `architecture-classifications`, `rule-evaluations`, and baseline comparisons.
     - Complete source text is never written to `.archweave/cache/`; transient UTF-8 buffers from the single-pass verification read (`<= 2 MiB` per file, `64 MiB` preload cap) are stripped immediately after analysis completes.

3. **Explicit Incompleteness Preserved**:
   `AnalysisInputManifest.complete` remains `false`. Tampering `complete` to `true` or introducing unexpected keys fails strict runtime schema validation and marks the cache `corrupted`, triggering full-analysis recovery.

4. **Shared Session, CLI, and MCP Integration**:
   Extend `AnalysisSession` directly (when `registriesAreStable: true` and `persistentCache !== false`), exposing `persistentCache` telemetry (`status`, `hit`, `compatible`, `cacheSizeBytes`, `analysisGeneration`, `reusedRecords`, `invalidatedRecords`, `recomputedRecords`, input counts, `fallbackReasons`, `analysisMode`, `trustModel`). Wire CLI commands (`index`, `index rebuild`, `index status`, `cache status`, `cache clear`, `scan`, `graph`, `check`, `context`, `impact`, `search`, `dependencies`, `dependents`, `mcp serve`) and read-only MCP inspection tools (`get_index_status`, `get_cache_status`) through this shared service. `cache clear` validates containment and entry ownership before deleting only `.archweave/cache/` files.

## Consequences

- Separate ArchWeave processes safely reuse verified pre-semantic discovery, workspace, compiler-config, and input-verification work while guarantees on architecture rule compliance (`check`) remain rooted in fresh local semantic evaluation against the live filesystem.
- Corrupt, incompatible, oversized, tampered, or symlink-escaped caches degrade cleanly to full analysis without failing `check`/`scan`/`graph`/`mcp` (while `index`, `index status`, `cache status`, and `cache clear` surface `unsafe` exit status `2` and `cache clear` refuses ambiguous deletions).
- Cross-process warm hits trade pure persistent semantic caching (not safe yet until sound cross-file semantic invalidation and trust guarantees exist) for security: warm cross-process runs achieve near-parity wall latency with uncached full analysis while avoiding redundant directory walks and config probing and reporting deterministic generation identity.

## Limitations

- Semantic, graph, and rule evaluation records are recomputed on every new process; cross-process persistent semantic caching remains future work.
- Verification remains point-in-time rather than an OS filesystem transaction across concurrent external edits.
- `.archweave/snapshots/` commands (`snapshot`, `drift`), file watching, and staged/historical Git analysis remain separate future tasks.
