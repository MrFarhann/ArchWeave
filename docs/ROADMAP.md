# Roadmap

1. **Phase 1 & 2**: The JavaScript and TypeScript foundation, workspace resolution, graph, presets, rules, baselines, and CLI are implemented in preview. Phase 2's previous commit passed cross-platform CI; current changes need their own verification.
2. **Phase 3 (in progress)**: The preview includes local MCP tools, deterministic context and suggestions, managed agent guidance, and Git-aware current-tree reports. Finish and validate complete context quality, policy coverage, historical change comparison, robust agent integrations, and production behavior before declaring this phase complete.
3. **Phase 4 (in progress)**: Finish complete analysis input manifests, correctness-checked incremental indexing, persistent cache recovery and integration, snapshot and drift commands, optional watching, and benchmarks. Supported source modifications reuse compiler inputs but still trigger full semantic reanalysis; other changes fall back to a full parse.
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

Phase 4 currently uses bounded, point-in-time discovery fingerprints plus compiler read and resolution-probe tracking for in-memory MCP freshness. Verified sessions expose a partial versioned manifest and partial resolution ownership; it explicitly remains incomplete. The session integrates the reverse-dependency invalidation planner to select safe syntax reuse, not semantic reuse. A snapshot comparison/storage prototype is not integrated into commands. Snapshot storage supports bounded metadata pages, but capture is not bound to verified sessions. Acceptance requires complete manifests, changed/added/deleted file and configuration invalidation, results equivalent to a full scan, validated cache recovery, and explainable snapshot comparisons.

Stable v1.0.0 requires all eight named language/framework adapters (JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular) to provide full discovery, AST/semantic analysis, enriched graphs, entry points, rules, realistic fixtures, tests, and documentation. Detection alone does not satisfy the release gate. See [implementation status](../IMPLEMENTATION_STATUS.md).
