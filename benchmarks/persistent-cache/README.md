# Persistent Analysis Cache Benchmark

Build the workspace, then run:

```sh
pnpm build
node --expose-gc benchmarks/persistent-cache/run.mjs --sizes=120,1000 --runs=3 > benchmarks/persistent-cache/measurement-phase44-win32.json
```

`--sizes` accepts source counts from `16` to `10000` (default `120,1000`), and `--runs` accepts `1` to `100` (default `3`). Each scenario spawns a fresh OS Node process importing the built `@archweave/core` and `@archweave/language-adapters` packages so cross-process reuse, startup, validation, recovery, and semantic equivalence are measured in separate processes.

## Scenarios

Each cycle generates an 8-package TypeScript workspace (`mod-0`..`mod-n`, `@shared` path alias, and a consumed `.d.ts` declaration under `node_modules`) and measures five separate-process scenarios:

1. **Cold process without cache**: `AnalysisSession` with `persistentCache: false` and no `.archweave/cache/` directory.
2. **New process with valid persistent cache**: fresh process verifying `.archweave/cache/` (`status: 'hit'`), reusing verified discovery, workspace layout, compiler config mapping, input manifest, and source fingerprints while recomputing semantic and architecture checks under `recompute-semantic-and-architecture`.
3. **New process with partially invalidated cache**: fresh process after modifying one source file (`status: 'partial-hit'`), preserving valid unchanged input records while invalidating and recomputing changed inputs and all semantic/rule evaluations.
4. **Incompatible-cache fallback**: fresh process reading a `schemaVersion: 999` `metadata.json`, falling back safely to full analysis (`status: 'incompatible'`) and republishing compatible cache records.
5. **Corrupted-cache recovery**: fresh process encountering truncated JSON in `metadata.json` (`status: 'corrupted'`), safely recovering via full analysis and republishing valid cache records.

Every run verifies exact output equivalence (`files`, `edges`, `symbols`, `exports`, `diagnostics`, `violations`) against an independent standalone `checkWorkspace()` oracle subprocess on both the baseline and edited trees.
