# Roadmap

1. **Phase 1 & 2**: The JavaScript and TypeScript foundation, workspace resolution, graph, presets, rules, baselines, and CLI are implemented in preview. Phase 2's previous commit passed cross-platform CI; current changes need their own verification.
2. **Phase 3 (in progress)**: The preview includes local MCP tools, deterministic context and suggestions, managed agent guidance, and Git-aware current-tree reports. Finish and validate complete context quality, policy coverage, historical change comparison, robust agent integrations, and production behavior before declaring this phase complete.
3. **Phase 4 (in progress)**: Build on the bounded persistent analysis cache (`.archweave/cache/`) and `index`/`cache` CLI + MCP status integration toward complete analysis input manifests, safe cross-process semantic/incremental reuse (only where soundness and trust are proven), snapshot and drift commands, optional watching, and benchmarks. Currently, separate processes reuse verified pre-semantic discovery/workspace/compiler-config/input records while always recomputing semantic and rule evaluations; within a single session, supported source modifications reuse compiler syntax trees with full semantic reanalysis.
4. **Dedicated React and Next.js analysis and rules**:
   - React: component dependency boundaries, hook/component placement conventions, context relationships.
   - Next.js: client/server boundary validation (`"use client"` / `"use server"`), `server-only` restrictions, App/Pages route and layout conventions, framework entrypoints.
5. **Dedicated Vue.js and Nuxt analysis and rules**:
   - Vue.js: Single File Component (`.vue`) script/template parsing, composable and store boundaries, component dependency graphs.
   - Nuxt: auto-import resolution, client/server separation, Nitro server route analysis.
6. **Dedicated NestJS analysis and rules**:
   - Module dependency relationships, controller/provider boundaries, DI analysis, module export/import contracts.
7. **Dedicated Angular analysis and rules**:
   - DI relationships, service/component boundaries, NgModule and standalone component relationships.
8. **Production readiness**: Validated security audit, npm packaging, benchmarks, and cross-platform release validation.

Phase 4 currently integrates a versioned, symlink-contained persistent cache (`.archweave/cache/`) into `AnalysisSession`, CLI commands (`index`, `index rebuild`, `index status`, `cache status`, `cache clear`, `scan`, `graph`, `check`, `context`, `impact`), and read-only MCP status tools (`get_index_status`, `get_cache_status`) alongside bounded point-in-time discovery fingerprints and compiler read/probe tracking. Verified sessions expose a partial versioned manifest and partial resolution ownership (`complete: false`), which explicitly remains incomplete. Under the `recompute-semantic-and-architecture` trust model (ADR 0006), separate processes treat cached records as untrusted data: independently verified discovery, workspace layout, compiler-config mappings, and input fingerprints can be reused, while TypeScript semantic checks, graphs, and architecture rule evaluations are always recomputed. Snapshot CLI commands (`snapshot`, `drift`), file watching, and staged/historical Git content analysis remain unimplemented. Phase 4 is not declared complete.

Stable v1.0.0 requires all eight named language/framework adapters (JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular) to provide full discovery, AST/semantic analysis, enriched graphs, entry points, rules, realistic fixtures, tests, and documentation. Detection alone does not satisfy the release gate. See [implementation status](../IMPLEMENTATION_STATUS.md).
