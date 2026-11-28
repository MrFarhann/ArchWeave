# Architecture

The framework-independent core discovers source and workspace packages, parses JavaScript and TypeScript, gathers selected compiler-backed facts, resolves supported imports, constructs an in-memory graph, and serves shared analysis and query functions. CLI commands call those services. An adapter registry composes detections per package; framework-specific analysis should contribute facts to the core instead of duplicating graph, diagnostics, configuration, or policy engines. MCP is planned, not implemented.

Workspace discovery recognizes pnpm workspace patterns and package.json workspace declarations. Each package receives its own adapter selection. Explicit workspace/path dependency declarations can support resolution of package exports and subpaths to files already discovered in the workspace. Name matches alone remain uncertain; the unified graph records package declarations separately from source imports. A source import and a package declaration are not proof of an installed runtime relationship.

The TypeScript checker first uses ordinary compiler resolution. When that cannot resolve a static import or re-export, it can use the same explicit-evidence workspace resolver to identify selected cross-package symbol references and calls. The fallback does not map `require` or dynamic imports, and cross-package semantic coverage remains incomplete.

The preview graph includes packages, files, selected symbols, and external dependencies, with partial semantic relationships. File queries follow static imports and re-exports and can return evidence paths; they cannot establish complete runtime behavior. Runtime relationships between applications require explicit configuration or reliable static evidence.

React, Next.js, Vue.js, Nuxt, NestJS, and Angular adapters currently detect frameworks only. The adapter and evidence boundaries are described in [ADR 0001](adr/0001-adapter-boundary.md) and [ADR 0002](adr/0002-workspace-evidence.md). See [implementation status](../IMPLEMENTATION_STATUS.md) for limitations and pending work.
