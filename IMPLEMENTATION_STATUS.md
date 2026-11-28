# Implementation status

## Scope and release gate

ArchWeave is an initial preview. Stable v1.0.0 requires production-quality support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular, including framework-specific analysis, rules, graph relationships, context and impact integration, realistic fixtures, documentation, and integration tests. Detection alone does not satisfy this gate. The foundation milestone is still in progress.

## Working preview functionality

- A pnpm TypeScript workspace, development tooling, an adapter contract and registry, and per-package adapter selection.
- JavaScript and TypeScript source discovery, nested `.gitignore` handling, syntax parsing, imports, selected symbols and exports, partial checker-backed references, resolution diagnostics, and file-level cycles. Framework adapters for React, Next.js, Vue.js, Nuxt, NestJS, and Angular provide detection only; Vue SFCs are not parsed.
- Workspace manifest discovery and internal dependency candidates with evidence. Supported explicit workspace and path declarations can resolve package imports through selected exports and subpaths to discovered source files. Duplicate names and name-only matches remain uncertain.
- When normal compiler resolution fails, the TypeScript checker can use that explicit-evidence workspace resolver for static imports and re-exports, enabling selected cross-package symbol references and calls. This does not provide complete cross-package semantics.
- An in-memory directed graph and versioned snapshot covering workspace, package, file, symbol, and external dependency nodes with selected evidence-backed relationships. Module nodes are created where static import/export evidence exists; coverage is incomplete. File dependency, dependent, and potential impact queries return shortest static paths.
- `init`, `doctor`, `scan`, `graph`, `search`, `dependencies`, `dependents`, and `impact` CLI commands. `init` only creates a basic data-only configuration; it does not infer or enforce architecture rules.
- JavaScript, TypeScript, and multi-package fixtures, plus unit and integration tests covering portions of the above.

## In progress and pending

- The workspace resolver does not support every package-manager and Node/TypeScript resolution feature. Export arrays, workspace aliases, and version-range validation are incomplete; name-only dependency candidates are not asserted as local imports. Cross-package symbol semantics are partial; the checker fallback does not map `require` or dynamic imports. Package links describe manifest evidence, not verified installed runtime behavior.
- Graph and query coverage is partial: unresolved imports remain diagnostics, queries operate on discovered file import/re-export edges, and static impact does not cover all runtime behavior. IDs for symbols depend on source location. No cross-application HTTP or other runtime relationships are inferred without explicit configuration or reliable static evidence.
- Source discovery uses fixed limits of 2 MiB per input, 100,000 entries, and directory depth 64, with diagnostics when discovery is incomplete; compiler reads are confined to the selected root. Workspace manifest/config reads and traversal have equivalent upper limits but fail explicitly when exceeded. The CLI prints partial reports and exits 2 for diagnostics marked `category: "incomplete"`; `init` aborts. This is not a complete resource or security boundary.
- Dedicated framework semantics, entry points, rules, enriched relationships, and framework-specific context and impact are pending. Detection does not complete framework support.
- Architecture enforcement, package-specific and workspace-wide rules, MCP, agent context retrieval, incremental indexing, drift analysis, and complete semantic analysis remain pending.
- Cross-platform behavior beyond the tested environment, performance, package availability, and security have not received production-readiness validation. Package names are provisional; no packages have been published.

## Technical decisions

- Keep graph operations and orchestration in the framework-independent core while composing applicable adapters per package. See [ADR 0001](docs/adr/0001-adapter-boundary.md).
- Keep evidence, unresolved cases, and workspace containment explicit; see [ADR 0002](docs/adr/0002-workspace-evidence.md).
- Cross-application runtime relationships require explicit configuration or reliable static evidence.

## Verification and next tasks

For the cross-platform CI reliability changes, `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` passed locally on Windows with Node.js 22; 54 tests passed. In GitHub Actions run 46126888064, Ubuntu and macOS passed and Windows passed lint after LF checkout normalization, but its CLI test exposed a Windows 8.3 short-path alias. The path comparison now uses the native filesystem resolver; a new remote run is still needed to verify all three operating systems. Production-readiness validation also remains outstanding.

Next: extend and validate workspace resolution and graph accuracy, implement architecture rules and useful context services, and add dedicated framework analysis in roadmap order. Keep the release gate open until all required support is operational and tested.
