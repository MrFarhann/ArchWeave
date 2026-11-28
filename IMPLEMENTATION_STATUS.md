# Implementation status

## Scope and release gate

ArchWeave is an active preview release (Phase 2 Architecture Enforcement complete locally). Stable v1.0.0 requires production-quality support for JavaScript, TypeScript, React, Next.js, Vue.js, Nuxt, NestJS, and Angular, including framework-specific analysis, rules, graph relationships, context and impact integration, realistic fixtures, documentation, and integration tests. Detection alone does not satisfy this gate.

## Implemented functionality (Phase 1 & Phase 2)

- **Core static & semantic analysis**: JavaScript/TypeScript source discovery, nested `.gitignore` handling, `.env*` and symlink containment, ES imports/re-exports, `import = require(...)`, `import('./x').Type`, CommonJS `require` (with local-shadow detection that avoids false positives from ambient `@types/node`), Node.js built-in module classification (`isBuiltin`), partial checker-backed references, file/package cycle detection (`cycles` and `runtimeCycles`), and `tsconfig.json` `outDir` -> `rootDir` + conditional export array resolution.
- **Graph engine**: Deterministic SHA-256 node/edge IDs, versioned `GraphSnapshot`, shortest static paths, SCC cycle detection, and bounded `dependencies`, `dependents`, and `impact` queries.
- **Architecture model & presets**: Layers, features, domains, modules, public APIs, internal boundaries, workspace-wide and package-specific policies, and 9 presets (`type-based`, `feature-based`, `domain-based`, `feature-sliced-design`, `atomic-design`, `layered`, `clean`, `hexagonal`, `custom`). Observation (`inspectArchitectureCandidates`) is strictly separated from enforcement.
- **Rule engine**: 13 built-in rules (`no-circular-dependencies`, `no-forbidden-imports`, `no-cross-feature-imports`, `no-cross-domain-imports`, `no-layer-violations`, `enforce-public-api`, `no-deep-imports`, `no-unresolved-imports`, `file-naming-convention`, `directory-naming-convention`, `max-module-dependencies`, `max-file-dependencies`, `restricted-external-dependencies`), runtime option validation, `off`/`info`/`warn`/`error` severities, custom `RuleRegistry`, and `FrameworkAdapter.rules` / `createRules()` registration hooks.
- **Configuration & baselines**: Extended data-only `archweave.config.json` (`schemaVersion: 1`, `include`, `exclude`, `baseline`, `architecture`, `rules`, `overrides`, `packages`) with strict 64 KiB and symlink checks, precedence (`preset -> workspace -> package -> overrides`), stable line-independent SHA-256 violation fingerprints, `.archweave/baseline.json` create/compare (`existing`, `new`, `resolved`, `stale`), and config digest compatibility checks.
- **CLI & dogfooding**: `init` (`--preset`, `--yes`/`--non-interactive`, `--json`), `doctor`, `scan`, `graph`, `search`, `dependencies`, `dependents`, `impact`, `check` (`--json`, `--baseline`, `--preset`, `--config`), `rules list`, `rules explain <id>`, `baseline create`, and `baseline compare` with standardized exit codes (`0`, `1`, `2`) and stdout JSON isolation. ArchWeave enforces its own monorepo boundaries via root `archweave.config.json` and CI.
- **Phase 3 public contracts**: Pure TypeScript contracts in `@archweave/core` (`ContextRetrievalRequest`, `ContextBundle`, `McpToolDefinition`, `AgentInstructionSyncPlan`, `AgentSkillGenerationSpec`, `PostModificationValidationReport`) without empty stub implementations.

## Experimental, limitations, and pending work

- **Multi-framework support (pending dedicated analysis & rules)**: React, Next.js, Vue.js, Nuxt, NestJS, and Angular adapters currently provide detection and file matching only; Vue SFCs (`.vue`) are not parsed. Dedicated framework AST/semantic analysis, entry points, and framework rules remain open before v1.0.0.
- **Partial resolution & semantics**: Export condition edge cases beyond object/array maps, workspace aliases to differently named packages, npm/git package resolution without explicit workspace links, and full runtime/dynamic-import semantics remain incomplete.
- **Containment & limits**: Discovery enforces 2 MiB per-file, 100,000 entries, depth 64, 64 KiB config limit, and 4 MiB baseline limit with realpath containment (`realpathSync.native`). These are defensive bounds, not an OS sandbox against concurrent filesystem races.
- **Phase 3 (planned)**: MCP server (`@archweave/mcp`), Agent Context Engine, architecture-aware context retrieval, `AGENTS.md` synchronization, Agent Skills generation, and post-modification agent validation. Studio and incremental caching remain planned.

## Verification

- Local Windows (Node.js 22): `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `node packages/cli/dist/index.js check` verified locally after implementation (exact run counts reported in session verification output).
- Remote GitHub Actions cross-platform matrix (`ubuntu-latest`, `windows-latest`, `macos-latest`): requires verification on the pushed commit via GitHub Actions before claiming remote multi-OS pass for Phase 2 changes. (Earlier baseline commit `6724eb2` passed on all three OSes in run `46127147791`.)
