# Context retrieval benchmark

This synthetic benchmark evaluates `@archweave/core` `buildContext` over the curated 15-file TypeScript fixture (`benchmarks/context-retrieval/fixture`). It includes:

- [tasks.json](tasks.json): the original 6 curated queries (authentication, payment, refund, shared-utility, service, cross-feature-boundary).
- [realistic-tasks.json](realistic-tasks.json): 7 task-oriented coding-agent scenarios (`edit`, `add-feature`, `refactor`, `public-api-impact`, `fix-violation`, `investigate-dependency`, `update-refund-tests`).

Expected files and constraint substrings are curated fixture judgments, not universal ground truth. The fixture is analyzed statically; source code and dependencies are never executed or installed.

From the repository root after `pnpm build`:

```bash
node benchmarks/context-retrieval/run.mjs --k 5 --iterations 3
node benchmarks/context-retrieval/run.mjs --k 5 --iterations 3 --matrix --tasks tasks.json
node benchmarks/context-retrieval/run.mjs --k 5 --iterations 3 --matrix --tasks realistic-tasks.json
pnpm exec vitest run benchmarks/context-retrieval/metrics.test.mjs
```

The runner analyzes the fixture once, runs one unmeasured warmup per task/configuration, and records p50/p95 warm latency (`performance.now()`), UTF-8 payload bytes, character length, deterministic `chars / 4` heuristic token estimates, truncation rate, precision@K, recall@K, task coverage, and curated constraint recall. `--matrix` compares legacy defaults, `compact` / `standard` / `detailed` profiles, `includeTests`/`includeImpact` toggles, and omitted metadata (`includeReasons`, `includeScores`, `includeEffectiveRules`, `includeLimitations`).

These small synthetic measurements do not establish real-world retrieval quality or statistical significance.
