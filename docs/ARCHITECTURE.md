# Architecture

The framework-independent `@archweave/core` discovers source and workspace packages, parses JavaScript and TypeScript, gathers compiler-backed semantic facts, constructs a deterministic graph, classifies architectural units, evaluates rules, and compares baselines. `@archweave/cli` consumes `@archweave/core` services and composes `@archweave/language-adapters` and `@archweave/framework-adapters`.

## Workspace and module resolution

Workspace discovery reads `pnpm-workspace.yaml` and `package.json` `workspaces` declarations. Explicit `workspace:` and `file:`/`link:` dependencies resolve package `exports` (including object maps, conditions, wildcards, and fallback arrays), `main`, `module`, and `types` back to discovered workspace source files, mapping declared `tsconfig.json` `outDir` -> `rootDir` build paths when present. Name-only matches remain uncertain candidates. Node.js built-in modules (`node:fs`, `fs`, etc.) are classified as external dependencies via `node:module` `isBuiltin`.

## Architecture model and enforcement

The architecture model supports layers, features, domains, modules, public APIs, internal boundaries, workspace-wide policies, package-specific policies, and 9 presets (`type-based`, `feature-based`, `domain-based`, `feature-sliced-design`, `atomic-design`, `layered`, `clean`, `hexagonal`, `custom`).

Structural detection (`inspectArchitectureCandidates`) is strictly separated from rule enforcement (`evaluateArchitecture`). No architectural convention is enforced without explicit configuration in `archweave.config.json` or explicit CLI flags.

## Agent services

The core exposes deterministic context ranking, location and similar-module suggestions, change reports, and managed agent guidance. CLI and the read-only MCP package call the same services. MCP keeps a caller-owned in-memory analysis session, verifies a bounded filesystem fingerprint before reuse, and reanalyzes when it changes. Supported ordinary-module edits may reuse parsed trees and a compatible prior TypeScript program, while all semantic records and rules are recomputed. Unsupported edits fall back to full analysis; unverifiable results are rejected by MCP. This is point-in-time verification, not a filesystem lock. There is no file watcher or persistent incremental index. Context uses configured policy classification but only reports a subset of policy constraints; ranking and impact depend on incomplete static evidence.

Git-aware reports select changed paths from Git but validate the current working tree. They distinguish current findings affecting those paths from newly introduced findings, which are only known relative to a compatible architecture baseline. See [ADR 0004](adr/0004-agent-intelligence.md).

## Framework boundary

React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide detection and file-matching adapters only. `FrameworkAdapter` supports optional rule contribution hooks (`rules` / `createRules()`), while core owns rule registration, configuration validation, and evaluation. See [ADR 0001](adr/0001-adapter-boundary.md), [ADR 0002](adr/0002-workspace-evidence.md), and [ADR 0003](adr/0003-architecture-enforcement-and-baselines.md).
