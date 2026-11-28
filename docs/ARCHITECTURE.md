# Architecture

The framework-independent `@archweave/core` discovers source and workspace packages, parses JavaScript and TypeScript, gathers compiler-backed semantic facts, constructs a deterministic graph, classifies architectural units, evaluates rules, and compares baselines. `@archweave/cli` consumes `@archweave/core` services and composes `@archweave/language-adapters` and `@archweave/framework-adapters`.

## Workspace and module resolution

Workspace discovery reads `pnpm-workspace.yaml` and `package.json` `workspaces` declarations. Explicit `workspace:` and `file:`/`link:` dependencies resolve package `exports` (including object maps, conditions, wildcards, and fallback arrays), `main`, `module`, and `types` back to discovered workspace source files, mapping declared `tsconfig.json` `outDir` -> `rootDir` build paths when present. Name-only matches remain uncertain candidates. Node.js built-in modules (`node:fs`, `fs`, etc.) are classified as external dependencies via `node:module` `isBuiltin`.

## Architecture model and enforcement

The architecture model supports layers, features, domains, modules, public APIs, internal boundaries, workspace-wide policies, package-specific policies, and 9 presets (`type-based`, `feature-based`, `domain-based`, `feature-sliced-design`, `atomic-design`, `layered`, `clean`, `hexagonal`, `custom`).

Structural detection (`inspectArchitectureCandidates`) is strictly separated from rule enforcement (`evaluateArchitecture`). No architectural convention is enforced without explicit configuration in `archweave.config.json` or explicit CLI flags.

## Framework boundary and Phase 3 contracts

React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide detection and file-matching adapters only. `FrameworkAdapter` supports optional rule contribution hooks (`rules` / `createRules()`), while core owns rule registration, configuration validation, and evaluation. Phase 3 MCP and Agent Context Engine interfaces live as pure contracts in `@archweave/core` (`src/contracts/phase3.ts`). See [ADR 0001](adr/0001-adapter-boundary.md), [ADR 0002](adr/0002-workspace-evidence.md), and [ADR 0003](adr/0003-architecture-enforcement-and-baselines.md).
