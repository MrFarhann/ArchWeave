# Benchmarks

Performance claims must come from reproducible measurements, not estimates. Planned datasets span small and large synthetic and representative repositories. Reports should describe dataset shape, hardware, runtime and ArchWeave versions, cache state, methodology, number of runs, and median and percentile timings. Measure indexing, resolution, traversal, rule evaluation, memory, graph size, and context and MCP latency when available.

Agent evaluations should compare identical tasks and starting states with comparable configurations, measuring observable outcomes such as task completion, context quality, regressions, and architecture violations. No benchmark results have been established yet.

The synthetic freshness benchmark is reproducible with `pnpm build` followed by `node benchmarks/freshness/run.mjs`. A single Windows x64 / Node 22.18.0 run and fixture details are recorded in [measurement-win32.json](../benchmarks/freshness/measurement-win32.json). Its five unchanged session queries took 52.71–60.39 ms, and a source-edit refresh matched a separate full report. This fixture-specific result does not measure persistent cache loading or incremental reanalysis and is not a real-world performance claim.

A subsequent run after the partial manifest and discovery changes is in [measurement-phase4-win32.json](../benchmarks/freshness/measurement-phase4-win32.json). It measured 50.83–63.96 ms for five unchanged queries and 200.79 ms for the full source-edit refresh versus 44.63 ms for standalone full analysis. The reports matched. It does not demonstrate an incremental speedup; persistent cache and end-to-end MCP latency are not measured by that benchmark.

The [incremental benchmark](../benchmarks/incremental/README.md) compares verified forced full and incremental session operations, standalone analysis, unchanged queries, and full fallback on scalable synthetic workspaces. It reports actual stage measurements and process memory as well as independent full-report equivalence. Stage timings can overlap; standalone timings omit session verification and cloning.

The [persistent cache benchmark](../benchmarks/persistent-cache/README.md) measures separate child Node OS processes across 120-source and 1,000-source 8-package synthetic workspaces (`node --expose-gc benchmarks/persistent-cache/run.mjs --sizes=120,1000 --runs=3`), recorded in [measurement-phase44-win32.json](../benchmarks/persistent-cache/measurement-phase44-win32.json) on Windows x64 / Node `v22.18.0` / TypeScript `5.9.3` (13th Gen Intel Core i5-13400F, 16 logical CPUs). All scenarios verified full-analysis equivalence (`equivalentToFullAnalysis: true`):

- **120 source files (3 runs)**:
  - Cold without cache: median session **447.26 ms** (p95 **450.66 ms**), subprocess **885.70 ms**, 0 reused / 120 recomputed, cache **0 B**, median RSS **113,205,248 B**, heap **41,468,856 B**.
  - Valid persistent cache (`hit`): median session **457.87 ms** (p95 **467.41 ms**), subprocess **881.15 ms**, **173** reused pre-semantic inputs / **173** semantically recomputed, cache **115,985 B**, median RSS **114,618,368 B**, heap **41,611,408 B**.
  - Partially invalidated cache (`partial-hit`, 1 edited file): median session **537.96 ms** (p95 **1,036.30 ms**), subprocess **1,003.61 ms**, **159** reused / **14** invalidated / **173** recomputed, cache **231,603 B**, median RSS **114,122,752 B**, heap **41,694,344 B**.
  - Incompatible fallback (`schemaVersion: 999` -> `incompatible`): median session **478.18 ms**, subprocess **938.42 ms**, 0 reused / 132 recomputed, latest generation **115,985 B** (disk **346,401 B** across retained generations).
  - Corrupted recovery (malformed JSON -> `corrupted`): median session **462.74 ms**, subprocess **917.66 ms**, 0 reused / 132 recomputed, latest generation **115,985 B** (disk **346,401 B**).
- **1,000 source files (3 runs)**:
  - Cold without cache: median session **2,216.58 ms** (p95 **2,227.38 ms**), subprocess **2,669.62 ms**, 0 reused / 1,000 recomputed, cache **0 B**, median RSS **156,073,984 B**, heap **68,610,432 B**.
  - Valid persistent cache (`hit`): median session **2,359.89 ms** (p95 **2,425.67 ms**), subprocess **2,798.87 ms**, **1,053** reused pre-semantic inputs / **1,053** semantically recomputed, cache **870,953 B**, median RSS **157,655,040 B**, heap **68,519,328 B**.
  - Partially invalidated cache (`partial-hit`, 1 edited file): median session **2,284.05 ms** (p95 **2,289.43 ms**), subprocess **2,729.22 ms**, **929** reused / **124** invalidated / **1,053** recomputed, cache **1,741,539 B**, median RSS **161,107,968 B**, heap **68,640,968 B**.
  - Incompatible fallback (`incompatible`): median session **2,419.09 ms**, subprocess **2,860.82 ms**, 0 reused / 1,012 recomputed, latest generation **870,953 B** (disk **2,611,303 B**).
  - Corrupted recovery (`corrupted`): median session **2,500.16 ms**, subprocess **2,944.92 ms**, 0 reused / 1,012 recomputed, latest generation **870,953 B** (disk **2,611,303 B**).

Because `recompute-semantic-and-architecture` always recomputes TypeScript compilation, dependency graphs, and architecture rule checks from live source files across separate OS processes rather than trusting serialized semantic records from disk, warm persistent cache hits achieve near-parity latency with uncached full analysis (+10.6 ms at 120 sources, +143.3 ms at 1,000 sources) while safely reusing verified discovery, workspace layout, compiler-config mappings, and input fingerprints (`173` inputs at 120 sources; `1,053` inputs at 1,000 sources) under strict bounded storage (`< 1 MiB` per 1,000-source generation). These synthetic local runs do not establish general real-world speedup.

## Phase 5 MCP Token Efficiency & Context Retrieval Benchmarks

> **Token measurement note**: JSON payload sizes are measured directly in UTF-8 bytes and UTF-16 character counts. Estimated token figures use the deterministic heuristic `Math.ceil(chars / 4)`, not an exact model-specific BPE tokenizer. Wire totals (`totalWireBytes`) include both `structuredContent` and the compatibility JSON `content[0].text` block. Single-representation context estimates reflect one copy injected into model context.

### MCP Tool Definitions & Response Payloads (`after-matrix-win32.json`)

Measured via stdio against `@modelcontextprotocol/server@2.4.0` on the 15-file synthetic TypeScript fixture with Git history, `.archweave/baseline.json`, a rule violation, and a working-tree modification ([after-matrix-win32.json](../benchmarks/mcp-tokens/after-matrix-win32.json) vs pre-Phase-5 [baseline-before-win32.json](../benchmarks/mcp-tokens/baseline-before-win32.json)):

| Configuration | Tools (`list`) | Definition Size | Calls | Structured Bytes | Wire Bytes | Mean / Max Structured | Heuristic Context Tokens | Delta vs Baseline |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Pre-Phase-5 baseline** | `21` | `11,293 B` (`~2,824`) | `22` | `75,957 B` | `160,110 B` | `3,453 B` / `11,389 B` | `~18,999` | `—` |
| **`standard-all` (default)** | `21` | `11,167 B` (`~2,792`, `-1.1%`) | `22` | `38,306 B` | `81,760 B` | `1,741 B` / `9,368 B` | `~9,584` | **`-49.6%` response bytes** |
| **`compact-all`** | `21` | `11,167 B` (`~2,792`, `-1.1%`) | `22` | `23,829 B` | `51,546 B` | `1,083 B` / `4,019 B` | `~5,965` | **`-68.6%` response bytes** |
| **`detailed-all`** | `21` | `11,167 B` (`~2,792`, `-1.1%`) | `22` | `81,140 B` | `171,098 B` | `3,688 B` / `13,704 B` | `~20,293` | `+6.8%` (expanded schemas/rules) |
| **`standard-core` (`--tool-profile core`)** | `11` | `6,303 B` (`~1,576`, **`-44.2%`**) | `12` | `22,976 B` | `48,916 B` | `1,915 B` / `9,368 B` | `~5,748` | **`-44.2%` defs / `-69.8%` suite struct** |
| **`compact-core` (`--tool-profile core`)** | `11` | `6,303 B` (`~1,576`, **`-44.2%`**) | `12` | `14,297 B` | `30,780 B` | `1,191 B` / `4,019 B` | `~3,578` | **`-44.2%` defs / `-81.2%` suite struct** |

### Context Retrieval Profile Matrix (3 iterations, Windows x64, Node `v22.18.0`)

Reproducible with `node benchmarks/context-retrieval/run.mjs --k 5 --iterations 3 --matrix --tasks tasks.json` ([phase5-curated-matrix-win32.json](../benchmarks/context-retrieval/phase5-curated-matrix-win32.json)) and `--tasks realistic-tasks.json` ([phase5-realistic-matrix-win32.json](../benchmarks/context-retrieval/phase5-realistic-matrix-win32.json)):

- **Curated 6-task suite (`tasks.json`)**:
  - Pre-Phase-5 baseline (`k=5`): `precision@5 = 0.600`, `recall@5 = 0.917`, `meanBytes = 5,963.17 B`.
  - `legacy-baseline-params` (after ranking/test-attenuation fixes): `precision@5 = 0.667`, **`recall@5 = 1.000`**, `truncationRate = 0.833`, `meanBytes = 5,868.17 B` (`~1,467` heuristic tokens), `p50/p95 = 0.78/1.70 ms`.
  - `profile-compact`: `precision@5 = 0.467`, `recall@5 = 0.667` (tests omitted by default), `truncationRate = 0`, `meanBytes = 2,448 B` (`~612` heuristic tokens, **-58.3% vs `legacy`**), `p50/p95 = 0.48/0.57 ms`.
  - `profile-standard`: `precision@5 = 0.633`, `recall@5 = 0.958`, `truncationRate = 0`, `meanBytes = 5,953.33 B` (`~1,489` heuristic tokens), `p50/p95 = 0.65/1.15 ms`.
  - `profile-detailed`: `precision@5 = 0.667`, `recall@5 = 1.000`, `truncationRate = 0`, `meanBytes = 9,288.50 B` (`~2,323` heuristic tokens), `p50/p95 = 0.97/1.54 ms`.
  - `minimal-metadata` (benchmark mode: `maxFiles=5`, `includeImpact=true`, `includeReasons/Scores/EffectiveRules/Limitations=false`): `precision@5 = 0.667`, `recall@5 = 1.000`, `truncationRate = 0.833`, `meanBytes = 3,393.83 B` (`~849` heuristic tokens, **-42.2% vs `legacy`**), `p50/p95 = 0.49/0.86 ms`. Applying those metadata flags directly on top of `profile-standard` preserves `0.633 / 0.958` at `3,657.50 B` (`~915` heuristic tokens, `-38.6%` vs `profile-standard`).
- **Realistic 7-scenario coding-agent suite (`realistic-tasks.json`)**:
  - `legacy-baseline-params`: `precision@5 = 0.571`, `recall@5 = 0.952`, `truncationRate = 0.714`, `meanBytes = 5,902.29 B` (`~1,476` heuristic tokens), `p50/p95 = 0.91/1.30 ms`.
  - `profile-compact`: `precision@5 = 0.571`, `recall@5 = 0.929`, `truncationRate = 0.286`, `meanBytes = 2,979.57 B` (`~745` heuristic tokens, **-49.5% vs `legacy`**), `p50/p95 = 0.59/0.80 ms`.
  - `profile-standard`: **`precision@5 = 0.600`**, **`recall@5 = 1.000`**, `truncationRate = 0.143`, `meanBytes = 8,399.43 B` (`~2,100` heuristic tokens), `p50/p95 = 0.93/1.35 ms`.
  - `profile-detailed`: `precision@5 = 0.571`, `recall@5 = 0.952`, `truncationRate = 0`, `meanBytes = 11,079.14 B` (`~2,770` heuristic tokens), `p50/p95 = 1.27/1.89 ms`.
  - `tests-off-impact-off`: `precision@5 = 0.486`, `recall@5 = 0.798`, `meanBytes = 4,358.71 B` (`~1,090` heuristic tokens).
  - `minimal-metadata` (benchmark mode: `maxFiles=5`, `includeImpact=true`, `includeReasons/Scores/EffectiveRules/Limitations=false`): `precision@5 = 0.571`, `recall@5 = 0.952`, `truncationRate = 0.714`, `meanBytes = 3,524.00 B` (`~881` heuristic tokens, **-40.3% vs `legacy`**), `p50/p95 = 0.56/0.97 ms`. Applying those metadata flags directly on top of `profile-standard` preserves `0.600 / 1.000` at `5,143.71 B` (`~1,286` heuristic tokens, `-38.8%` vs `profile-standard`).

In every configuration above, `taskCoverage = 1.0` and `constraintRecall = 1.0` remained intact. These small curated synthetic benchmarks do not represent general large-repository workloads.
