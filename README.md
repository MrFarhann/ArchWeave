# ArchWeave

ArchWeave is a local-first architecture intelligence and enforcement platform for full-stack JavaScript and TypeScript repositories. It analyzes source code and workspace packages without executing analyzed project code, installing its dependencies, or requiring an external AI service or API key.

## Implemented functionality (Preview)

- **Static & semantic discovery**: Discovers JS/TS source, honors nested `.gitignore` and `.env*` / symlink containment rules, parses ES modules, CommonJS `require`, `import = require(...)`, `import('./x').Type` nodes, re-exports, symbols, and partial TypeScript checker references. Classifies Node.js built-in modules (`node:*` / built-in names) cleanly as external dependencies rather than false unresolved imports.
- **Workspace & cross-package resolution**: Discovers pnpm and `package.json` workspaces, preserves manifest evidence vs name-only candidates, and resolves package `exports` (including conditional maps and fallback arrays), `main`/`module`/`types`, and `tsconfig.json` `outDir` -> `rootDir` source layouts.
- **Directed dependency graph**: Deterministic SHA-256 node/edge IDs, shortest static paths, runtime vs type-only cycle detection, and bounded `dependencies`, `dependents`, and `impact` queries.
- **Architecture model & presets**: Supports layers, features, domains, modules, public APIs, internal boundaries, workspace-wide policies, package-specific policies, and 9 configurable presets (`type-based`, `feature-based`, `domain-based`, `feature-sliced-design`, `atomic-design`, `layered`, `clean`, `hexagonal`, `custom`). Structural observation (`inspectArchitectureCandidates`) remains strictly separate from enforcement; conventions are never enforced without explicit configuration.
- **Architecture rule engine**: 13 built-in rules (`no-circular-dependencies`, `no-forbidden-imports`, `no-cross-feature-imports`, `no-cross-domain-imports`, `no-layer-violations`, `enforce-public-api`, `no-deep-imports`, `no-unresolved-imports`, `file-naming-convention`, `directory-naming-convention`, `max-module-dependencies`, `max-file-dependencies`, `restricted-external-dependencies`), runtime-validated schemas, `off`/`info`/`warn`/`error` severities, workspace/package/path overrides, custom rules, and adapter rule hooks.
- **Baseline system**: Line-shift-stable SHA-256 violation fingerprints, `.archweave/baseline.json` creation and comparison (`existing`, `new`, `resolved`, `stale`), and configuration compatibility digests.
- **Agent intelligence preview**: Deterministic context ranking, evidence-backed location and similar-module suggestions, Git-aware change reports, project-local agent guidance generation, and a local read-only MCP server with 21 tools (including `get_index_status` and `get_cache_status`). See [agent workflows](docs/AGENTS.md) and [context retrieval](docs/CONTEXT.md).
- **Persistent cache & CLI dogfooding**: `init`, `doctor`, `scan`, `graph`, `search`, `dependencies`, `dependents`, `impact`, `check`, `index` (`rebuild`, `status`), `cache` (`status`, `clear`), `rules list`, `rules explain`, `baseline create`, and `baseline compare` with `--json` stdout isolation, cross-process `.archweave/cache/` reuse, and consistent exit codes (`0` clean, `1` blocking violations, `2` errors/invalid config/incomplete analysis/unsafe cache path). ArchWeave validates its own monorepo boundaries via `archweave.config.json` in CI.

## Experimental & incomplete areas

- React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide **framework detection and rule-registration contracts only**, not dedicated framework AST/semantic analysis or built-in framework rules. Vue SFCs (`.vue`) are discovered as candidates but not parsed.
- Semantic reference coverage across complex workspace setups and dynamic imports/CommonJS remains partial.
- Verified core sessions expose a versioned, immutable but incomplete manifest of observed inputs and partial resolution ownership (`complete: false`). It is not a complete dependency inventory and cannot justify semantic-record reuse across processes.
- Phases 3 and 4 remain in progress. `.archweave/cache/` persists verified workspace/discovery/compiler-config/input metadata across processes with untrusted-cache validation (`recompute-semantic-and-architecture`): independent filesystem verification enables safe cross-process reuse of pre-semantic records and detects source, package-export, `.d.ts`, negative-probe, and config changes, while semantic references, dependency graphs, and rule evaluations are always recomputed from live source files. Within a single running process/MCP session, supported source edits may reuse syntax trees and a prior TypeScript program; unsupported changes fall back to full analysis and unverifiable results fail closed. Verification is point-in-time, not a filesystem lock. Snapshot/drift CLI commands, file watching, and historical/staged-content analysis are not implemented. Context scores are ranking signals and token budgets are estimates; architecture and graph coverage are partial. Change reports select Git paths but analyze the current working tree, not the staged index or historical commit contents. New violations are unknown without a compatible, complete architecture baseline.

Stable v1.0.0 requires dedicated, tested support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular. Detection alone is not support. See [roadmap](docs/ROADMAP.md) and [implementation status](IMPLEMENTATION_STATUS.md).

## Run locally

Prerequisites: Node.js 22 or newer and pnpm 10.15.1.

```bash
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js check
node packages/cli/dist/index.js check fixtures/architecture-presets/feature-based --json
node packages/cli/dist/index.js rules list
node packages/cli/dist/index.js scan fixtures/monorepo --json
node packages/cli/dist/index.js context "architecture validation" --json
node packages/cli/dist/index.js agents sync --dry-run
node packages/cli/dist/index.js mcp serve .
```

Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` for full local verification. Package names are provisional and have not been published to npm.

## Documentation

- [Product](docs/PRODUCT.md), [architecture](docs/ARCHITECTURE.md), [specification](docs/SPECIFICATION.md), and [roadmap](docs/ROADMAP.md)
- [CLI specification](docs/CLI_SPEC.md), [rule engine](docs/RULE_ENGINE.md), [configuration](docs/CONFIGURATION.md), and [graph schema](docs/GRAPH_SCHEMA.md)
- [Plugin & adapter API](docs/PLUGIN_API.md), [security](docs/SECURITY.md), [testing](docs/TESTING.md), and [benchmarks](docs/BENCHMARKS.md)
- [MCP specification](docs/MCP_SPEC.md), [context retrieval](docs/CONTEXT.md), and [agent workflows](docs/AGENTS.md)
- ADRs: [0001 Adapter Boundary](docs/adr/0001-adapter-boundary.md), [0002 Workspace Evidence](docs/adr/0002-workspace-evidence.md), [0003 Architecture Enforcement & Baselines](docs/adr/0003-architecture-enforcement-and-baselines.md), [0004 Agent Intelligence](docs/adr/0004-agent-intelligence.md), [0005 Analysis Inputs](docs/adr/0005-analysis-inputs.md), [0006 Persistent Analysis Cache](docs/adr/0006-persistent-analysis-cache.md)

Licensed under the [MIT License](LICENSE).
