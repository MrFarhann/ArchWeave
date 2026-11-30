# Benchmarks

Performance claims must come from reproducible measurements, not estimates. Planned datasets span small and large synthetic and representative repositories. Reports should describe dataset shape, hardware, runtime and ArchWeave versions, cache state, methodology, number of runs, and median and percentile timings. Measure indexing, resolution, traversal, rule evaluation, memory, graph size, and context and MCP latency when available.

Agent evaluations should compare identical tasks and starting states with comparable configurations, measuring observable outcomes such as task completion, context quality, regressions, and architecture violations. No benchmark results have been established yet.

The synthetic freshness benchmark is reproducible with `pnpm build` followed by `node benchmarks/freshness/run.mjs`. A single Windows x64 / Node 22.18.0 run and fixture details are recorded in [measurement-win32.json](../benchmarks/freshness/measurement-win32.json). Its five unchanged session queries took 52.71–60.39 ms, and a source-edit refresh matched a separate full report. This fixture-specific result does not measure persistent cache loading or incremental reanalysis and is not a real-world performance claim.
