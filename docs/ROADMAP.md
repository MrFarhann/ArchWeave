# Roadmap

1. Foundation in progress: adapter boundaries, JavaScript and TypeScript analysis, workspace graph, partial semantic relationships, and bounded static queries.
2. Dedicated React and Next.js analysis and integration.
3. Dedicated Vue.js and Nuxt analysis and integration.
4. Dedicated NestJS analysis and integration.
5. Dedicated Angular analysis and integration.
6. Production readiness: validated security, packaging, performance, and cross-platform behavior.

The preview includes framework detection only for React, Next.js, Vue.js, Nuxt, NestJS, and Angular. The foundation, including module resolution, semantic analysis, graph queries, and containment, remains incomplete. Architecture enforcement, workspace-wide and package-specific rules, context retrieval, more complete impact analysis, and MCP must evolve alongside these milestones. Early previews may cover a subset.

Stable v1.0.0 requires all eight named language/framework adapters to provide detection and version evidence where possible, file discovery, AST and semantic analysis, enriched graphs, entry points, validation, impact and context integration, CLI and MCP integration, tests, realistic fixtures, and documentation. Each must actually work before being marked complete. See [implementation status](../IMPLEMENTATION_STATUS.md) for progress and immediate tasks.
