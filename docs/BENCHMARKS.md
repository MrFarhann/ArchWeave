# Benchmarks

Performance claims must come from reproducible measurements, not estimates. Planned datasets span small and large synthetic and representative repositories. Reports should describe dataset shape, hardware, runtime and ArchWeave versions, cache state, methodology, number of runs, and median and percentile timings. Measure indexing, resolution, traversal, rule evaluation, memory, graph size, and context and MCP latency when available.

Agent evaluations should compare identical tasks and starting states with comparable configurations, measuring observable outcomes such as task completion, context quality, regressions, and architecture violations. No benchmark results have been established yet.

The synthetic freshness benchmark is reproducible with `pnpm build` followed by `node benchmarks/freshness/run.mjs`. A single Windows x64 / Node 22.18.0 run and fixture details are recorded in [measurement-win32.json](../benchmarks/freshness/measurement-win32.json). Its five unchanged session queries took 52.71–60.39 ms, and a source-edit refresh matched a separate full report. This fixture-specific result does not measure persistent cache loading or incremental reanalysis and is not a real-world performance claim.

A subsequent run after the partial manifest and discovery changes is in [measurement-phase4-win32.json](../benchmarks/freshness/measurement-phase4-win32.json). It measured 50.83–63.96 ms for five unchanged queries and 200.79 ms for the full source-edit refresh versus 44.63 ms for standalone full analysis. The reports matched. It does not demonstrate an incremental speedup; persistent cache and end-to-end MCP latency are not measured by that benchmark.

The [incremental benchmark](../benchmarks/incremental/README.md) compares verified forced full and incremental session operations, standalone analysis, unchanged queries, and full fallback on scalable synthetic workspaces. It reports actual stage measurements and process memory as well as independent full-report equivalence. Stage timings can overlap; standalone timings omit session verification and cloning.
