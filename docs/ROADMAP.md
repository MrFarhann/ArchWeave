# Roadmap

1. **Phase 1 & 2**: The JavaScript and TypeScript foundation, workspace resolution, graph, presets, rules, baselines, and CLI are implemented in preview. Phase 2's previous commit passed cross-platform CI; current changes need their own verification.
2. **Phase 3 (in progress)**: The preview includes local MCP tools, deterministic context and suggestions, managed agent guidance, and Git-aware current-tree reports. Finish and validate complete context quality, policy coverage, historical change comparison, robust agent integrations, and production behavior before declaring this phase complete.
3. **Dedicated React and Next.js analysis and rules**:
   - React: component dependency boundaries, hook/component placement conventions, context relationships.
   - Next.js: client/server boundary validation (`"use client"` / `"use server"`), `server-only` restrictions, App/Pages route and layout conventions, framework entrypoints.
4. **Dedicated Vue.js and Nuxt analysis and rules**:
   - Vue.js: Single File Component (`.vue`) script/template parsing, composable and store boundaries, component dependency graphs.
   - Nuxt: auto-import resolution, client/server separation, Nitro server route analysis.
5. **Dedicated NestJS analysis and rules**:
   - Module dependency relationships, controller/provider boundaries, DI analysis, module export/import contracts.
6. **Dedicated Angular analysis and rules**:
   - DI relationships, service/component boundaries, NgModule and standalone component relationships.
7. **Production readiness**: Validated security audit, incremental analysis/caching, npm packaging, benchmarks, and cross-platform release validation.

Phase 4 begins with bounded, point-in-time in-memory freshness verification and automatic full refresh for MCP. Incremental indexing, persistent caching, watching, versioned architecture snapshots, and drift detection remain planned. Acceptance requires changed/added/deleted file and configuration invalidation, results equivalent to a full scan, validated cache recovery, and explainable snapshot comparisons.

Stable v1.0.0 requires all eight named language/framework adapters (JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular) to provide full discovery, AST/semantic analysis, enriched graphs, entry points, rules, realistic fixtures, tests, and documentation. Detection alone does not satisfy the release gate. See [implementation status](../IMPLEMENTATION_STATUS.md).
