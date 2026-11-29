# Context retrieval benchmark

This small synthetic benchmark uses six manually curated tasks for authentication, payments, refunds, a shared utility, a service, and a cross-feature boundary. Expected files and constraint substrings are judgments encoded in `tasks.json`, not exhaustive ground truth. The fixture is analyzed statically; its code and dependencies are not executed or installed.

From the repository root:

```bash
pnpm build
node benchmarks/context-retrieval/run.mjs --k 5 --iterations 3
pnpm exec vitest run benchmarks/context-retrieval/metrics.test.mjs
```

The runner prints JSON. It analyzes the fixture once, performs an unmeasured warmup per task, and measures each subsequent call to `buildContext` using `performance.now()`. It reports environment information, the single analysis duration, p50/p95 warm retrieval latency, returned JSON bytes, per-task and mean precision/recall at K, the fraction of tasks retrieving at least one expected file, and recall for curated constraint substrings. Precision divides by K even when fewer than K files are returned. `maxFiles` is K, `maxTokens` is 32000, and tests/impact are included.

This is a small, synthetic, non-independent benchmark, not a claim of real-world retrieval quality, latency, or statistical significance. Timings vary by host and workload. Expand and review the manually labeled tasks and include representative projects before drawing broader conclusions. There is no baseline model or external service.
