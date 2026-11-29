# Specification

ArchWeave provides local-first deterministic static/semantic analysis and architecture enforcement for JavaScript and TypeScript single projects and monorepos.

## Implemented capabilities

1. **Analysis foundation**: Bounded source discovery (`.gitignore`, `.env*`, symlink exclusion), ES module + CommonJS `require` + `import = require(...)` + `import('./x').Type` + re-export extraction, Node built-in classification, partial TypeScript checker references, workspace discovery (`pnpm-workspace.yaml` / `package.json` `workspaces`), explicit-evidence cross-package export/source-layout resolution, and a deterministic `DirectedGraph`.
2. **Architecture enforcement**: Architecture model (layers, features, domains, modules, public APIs, internal boundaries, workspace & package policies), 9 presets, 13 built-in rules with runtime option schemas, workspace/package/path overrides, custom/adapter rule registry, line-independent SHA-256 violation fingerprints, baseline create/compare, and CLI commands (`init`, `doctor`, `scan`, `graph`, `search`, `dependencies`, `dependents`, `impact`, `check`, `rules`, `baseline`).

## Mandatory multi-framework scope & pending milestones

- Stable v1.0.0 requires complete, tested support for **JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular** (detection alone is insufficient). Currently React, Next.js, Vue.js, Nuxt, NestJS, and Angular provide detection only.
- Phase 3 is in progress: preview MCP, deterministic context retrieval, managed agent guidance, and Git-aware current-tree validation are implemented with documented limitations. Complete and validate the remaining agent intelligence requirements before marking the phase complete.
- Never execute analyzed code or install analyzed project dependencies. Never invent unverified runtime relationships or enforce inferred architectural presets without explicit configuration. See [roadmap](ROADMAP.md), [implementation status](../IMPLEMENTATION_STATUS.md), and [security](SECURITY.md).
