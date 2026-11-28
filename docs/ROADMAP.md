# Roadmap

1. **Phase 1 & 2 (Implemented locally; cross-platform CI check pending remote run)**: JavaScript and TypeScript static/semantic foundation, workspace resolution, deterministic graph, architecture model & 9 presets, 13-rule enforcement engine, baseline system, expanded CLI, and monorepo dogfooding.
2. **Phase 3 (Next Milestone — Contracts prepared, implementation pending)**:
   - Local MCP Server (`@archweave/mcp`) exposing indexed workspace overview, dependencies, architecture check diagnostics, context retrieval, and impact analysis.
   - Agent Context Engine and architecture-aware context retrieval (`ContextRetrievalRequest`, `ContextBundle`).
   - Agent instruction generation, `AGENTS.md` synchronization (`AgentInstructionSyncPlan`), and Agent Skills generation (`AgentSkillGenerationSpec`).
   - Post-modification architecture validation (`PostModificationValidationReport`).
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

Stable v1.0.0 requires all eight named language/framework adapters (JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular) to provide full discovery, AST/semantic analysis, enriched graphs, entry points, rules, realistic fixtures, tests, and documentation. Detection alone does not satisfy the release gate. See [implementation status](../IMPLEMENTATION_STATUS.md).
