# ArchWeave

ArchWeave is an early-preview architecture intelligence platform for full-stack JavaScript and TypeScript repositories. It is local-first and does not require an AI service, API key, or authentication. The goal is to help developers and coding agents understand dependencies, assess change impact, and protect architecture boundaries across workspaces.

## Current preview

The scanner discovers JavaScript and TypeScript source, parses imports and selected declarations, and uses the TypeScript compiler for partial module and semantic analysis. It reports unresolved imports and syntax diagnostics, identifies file cycles, discovers workspace packages, and composes detection adapters per package. The graph includes workspace packages, discovered files and symbols, and evidence-backed relationships. Explicit workspace declarations can resolve supported package exports to discovered source. `dependencies`, `dependents`, and `impact` query static file relationships with paths explaining results; they are not a complete runtime impact analysis.

React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently have **framework detection only**, not dedicated framework analysis or rules. Vue single-file components are discovered but not parsed. Semantic analysis, workspace resolution, graph queries, and containment are incomplete; architecture enforcement, context retrieval, MCP, and incremental analysis remain pending. This preview is not a stable release. See [implementation status](IMPLEMENTATION_STATUS.md) for details.

Stable v1.0.0 requires dedicated, tested support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular, including adapter composition in multi-framework workspaces. Detection alone is not support. The [roadmap](docs/ROADMAP.md) defines the release gate.

## Run locally

Prerequisites: Node.js 22 or newer and pnpm 10.15.1. From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js scan fixtures/monorepo --json
node packages/cli/dist/index.js graph fixtures/monorepo --json
node packages/cli/dist/index.js dependents packages/shared/src/index.ts fixtures/monorepo --depth 3 --json
```

Replace the fixture path with a project directory. `init` creates only a basic data-only configuration file; it does not configure architecture policies. See the [CLI specification](docs/CLI_SPEC.md) for commands and limitations. Run `pnpm test` and `pnpm lint` for validation. Package names are provisional and have not been verified for npm availability; packages have not been published.

## Documentation

- [Product](docs/PRODUCT.md), [architecture](docs/ARCHITECTURE.md), and [roadmap](docs/ROADMAP.md)
- [CLI](docs/CLI_SPEC.md), [graph schema](docs/GRAPH_SCHEMA.md), and [configuration](docs/CONFIGURATION.md)
- [Security](docs/SECURITY.md), [testing](docs/TESTING.md), and [benchmarks](docs/BENCHMARKS.md)
- [MCP specification](docs/MCP_SPEC.md) describes planned functionality.

The project is licensed under the [MIT License](LICENSE).
