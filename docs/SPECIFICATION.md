# Specification

The first implementation milestone is a useful JavaScript and TypeScript static-analysis foundation: project and file discovery, AST-based import/export extraction, module resolution, a deterministic dependency graph, cycle detection, structured diagnostics, and CLI access. Features must have functioning implementation, relevant tests, and documentation before they are marked complete.

The long-term product must support monorepos with package-specific and workspace-wide policies, cross-package analysis, context retrieval, impact analysis, and CLI and MCP access to shared intelligence. Framework support is mandatory for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular before stable v1.0.0. Each requires its own analysis, entry points, relationships, rules, integration, fixtures, and tests; detection alone is insufficient.

Never execute analyzed source or install its dependencies. Diagnose unresolved references rather than inventing edges. See the [roadmap](ROADMAP.md) and [security model](SECURITY.md).
