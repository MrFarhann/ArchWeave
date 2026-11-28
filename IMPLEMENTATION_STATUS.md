# Implementation status

## Scope and release gate

ArchWeave is an initial preview. Stable v1.0.0 requires production-quality support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular, including framework-specific analysis, rules, graph relationships, context and impact integration, realistic fixtures, documentation, and integration tests. Detection alone does not satisfy this gate.

## Implemented in this preview

- A pnpm TypeScript workspace, build and test tooling, initial documentation, and an extensible adapter registry.
- Local JavaScript and TypeScript source discovery and AST scanning, `.gitignore` handling, import and selected symbol extraction, TypeScript-based module resolution, unresolved and parse diagnostics, and file-level cycle detection.
- `scan` and `graph` CLI commands with JSON output, backed by the shared analysis engine.
- Workspace manifest discovery and declared internal dependency candidates, with package-specific adapter selection.
- JavaScript and TypeScript language detection and detection-only adapters for React, Next.js, Vue.js, Nuxt, NestJS, and Angular; framework matches include evidence and version constraints where available.
- JavaScript and TypeScript fixtures and unit and integration tests, including CLI JSON tests.

## Limitations and pending work

- Dedicated framework semantics, entry points, relationships, validation rules, context enrichment, and framework semantic integration fixtures are not implemented. Vue single-file components are discovery candidates and are not parsed.
- Workspace manifest references are evidence of declared dependencies, not a resolved unified workspace package graph. Cross-package analysis and package-specific and workspace-wide architecture rules remain pending.
- MCP, architecture enforcement, impact analysis, context retrieval, incremental indexing, and drift analysis are not implemented.
- Module resolution and static analysis are partial; unresolved references are reported rather than fabricated. There is no claim of comprehensive semantic or cross-application runtime analysis.
- Cross-platform behavior beyond the tested environment, performance, package availability, and security have not received production-readiness validation. Package names are provisional; no packages have been published.

## Decisions

- Compose applicable adapters per workspace package while keeping shared graph and analysis operations in the core. See [ADR 0001](docs/adr/0001-adapter-boundary.md).
- Represent cross-application runtime relationships only when supported by explicit configuration or reliable static evidence.

## Verification and next task

The build, typecheck, and lint passed and 25 tests passed on Windows with Node.js 22. Run `pnpm build`, `pnpm typecheck`, `pnpm test`, and `pnpm lint` from the repository root for current results.

Next: implement workspace-aware resolution of internal package imports and a unified workspace graph, with a realistic multi-package fixture and integration tests; then build architecture rules and context/impact services on that shared graph. Continue framework work in the roadmap order and update this tracker as functionality becomes operational.
