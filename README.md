# ArchWeave

ArchWeave is an architecture intelligence and enforcement platform in development for full-stack JavaScript and TypeScript repositories. It aims to help developers and coding agents understand dependencies, retrieve relevant context, assess impact, and enforce architecture boundaries across workspaces.

## Current preview

The initial local scanner discovers JavaScript and TypeScript source, extracts imports and selected symbols using the TypeScript compiler, resolves supported module references, reports unresolved references and syntax diagnostics, and finds file-level dependency cycles. It respects `.gitignore` during source discovery and does not execute analyzed source. `scan` and `graph` offer structured JSON output. Workspace discovery reads package manifests and records declared internal dependency candidates; the adapter registry selects language and framework detection adapters per package.

This is an early preview, not a stable release. React, Next.js, Vue.js, Nuxt, NestJS, and Angular have **detection only**: their framework semantics, rules, and graph relationships are not implemented. MCP, architecture enforcement, agent context retrieval, impact analysis, and a unified workspace package graph are also pending. Vue single-file components are discovered as candidates but are not parsed. See [implementation status](IMPLEMENTATION_STATUS.md) for details.

Stable v1.0.0 requires dedicated, tested support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular, including adapter composition in multi-framework workspaces. Framework detection alone is not support. The [roadmap](docs/ROADMAP.md) defines the release gate.

## Run locally

Prerequisites: Node.js 22 or newer and pnpm 10.15.1. From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js scan fixtures/typescript --json
```

Replace the fixture path with a project directory to scan it. Use `graph` in place of `scan` for graph-oriented human-readable output; both commands accept `--json`. JSON includes source files, dependency edges, symbols, diagnostics, cycles, and workspace detection evidence. The fixture intentionally includes an unresolved import and a cycle.

Run `pnpm test` for the test suite and `pnpm lint` for linting. Package names are provisional and have not been verified for npm availability; packages have not been published.

## Documentation

- [Product](docs/PRODUCT.md) and [architecture](docs/ARCHITECTURE.md)
- [Specification](docs/SPECIFICATION.md) and [roadmap](docs/ROADMAP.md)
- [CLI](docs/CLI_SPEC.md), [MCP](docs/MCP_SPEC.md), and [configuration](docs/CONFIGURATION.md)
- [Security](docs/SECURITY.md), [testing](docs/TESTING.md), and [benchmarks](docs/BENCHMARKS.md)

The project is licensed under the [MIT License](LICENSE).
