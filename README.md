<div align="center">
  <img src="docs/assets/logo.jpg" alt="ArchWeave Logo" width="160" />
  <h1>ArchWeave</h1>
  <p>
    <strong>Local-first, deterministic architecture intelligence, boundary enforcement, and persistent workspace indexing for JavaScript and TypeScript codebases.</strong>
  </p>
  <p>
    <a href="README.md"><strong>English</strong></a> &nbsp;·&nbsp; <a href="README.fa.md"><strong>فارسی (Persian)</strong></a>
  </p>
  <p>
    <a href="https://www.npmjs.com/org/archweave"><img src="https://img.shields.io/npm/v/@archweave/cli?style=flat-square&label=npm&color=cb3837" alt="npm @archweave/cli" /></a>
    <img src="https://img.shields.io/badge/status-active%20preview-indigo?style=flat-square" alt="Status: Active Preview" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-teal?style=flat-square" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/typescript-~5.9.2-blue?style=flat-square" alt="TypeScript ~5.9.2" />
    <img src="https://img.shields.io/badge/MCP-21%20read--only%20tools-2dd4bf?style=flat-square" alt="MCP 21 Read-Only Tools" />
    <img src="https://img.shields.io/badge/license-MIT-slate?style=flat-square" alt="License: MIT" />
  </p>
</div>

---

ArchWeave analyzes source code, dependency graphs, and workspace packages **deterministically and completely locally** — without executing analyzed project code, installing analyzed project dependencies, running lifecycle scripts, or calling external AI APIs.

> **Important Preview Notice**: ArchWeave is an **active preview**, not `v1.0.0`. Phases 3 and 4 remain **in progress and incomplete**. React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently support detection and adapter/rule-registration contracts only — dedicated framework AST/semantic analysis and framework-specific rules are **not yet implemented** and are mandatory before `v1.0.0`.

---

## Table of Contents

- [Core Principles](#core-principles)
- [Implementation Roadmap & Status Matrix](#implementation-roadmap--status-matrix)
- [Quick Start](#quick-start)
- [Architecture Presets & Rules](#architecture-presets--rules)
- [CLI Command Reference](#cli-command-reference)
- [Persistent Analysis Cache & Trust Model](#persistent-analysis-cache--trust-model)
- [MCP Server & Agent Integration](#mcp-server--agent-integration)
- [Monorepo Packages](#monorepo-packages)
- [Benchmarks & Verification](#benchmarks--verification)
- [Known Limitations](#known-limitations)
- [Documentation & ADRs](#documentation--adrs)

---

## Core Principles

- **Zero code execution on targets**: Analyzed source files, `package.json` scripts, and third-party modules are never executed or evaluated dynamically. Configurations (`archweave.config.json`) are strictly data-only JSON.
- **Observation is not enforcement**: Structural pattern recognition (`inspectArchitectureCandidates`) surfaces architectural candidates without imposing rules unless explicitly configured.
- **Fail closed on uncertainty**: Incomplete inputs (oversized files, unreadable paths, malformed configs, symlink escapes, or truncated traversals) emit explicit `incomplete` diagnostics (`exit 2`) rather than false passing verdicts.
- **Untrusted cache by design**: Persisted cache artifacts under `.archweave/cache/` treat matching SHA-256 digests as corruption detection only — never as authenticity proof or authorization to bypass rule checks.

---

## Implementation Roadmap & Status Matrix

Every capability below explicitly distinguishes what is usable today from what remains **incomplete** or **not implemented yet**.

| Phase / Area | Feature Set | Current Status | Notes & Boundaries |
| --- | --- | --- | --- |
| **Phase 1 — Core Engine** | JS/TS file discovery, nested `.gitignore`, `.env*` & symlink containment, ESM/CJS/type-only edge extraction, partial TypeScript checker references, workspace & `exports`/`outDir` resolution, SHA-256 `GraphSnapshot` & cycle detection | **Preview Implemented** | Complex dynamic imports, unusual `exports` maps, and workspace aliases without matching names remain partial. |
| **Phase 2 — Governance** | 9 architecture presets, 13 built-in rules (with RE2JS safe naming checks), workspace/package/path overrides, `.archweave/baseline.json` create/compare, CI exit codes (`0`, `1`, `2`) | **Preview Implemented** | Duplicate indistinguishable violation occurrences cannot always be disambiguated after line insertions. |
| **CLI & Enforcement (Phase 2 & 5)** | 9 presets, 13 rules, baseline create/compare, core-driven `stderr` progress spinner (`--no-progress`, strict `--json` stdout), structured human summaries, `graph` JSON/offline HTML export (`--output`, `--html`) | **Implemented (Preview)** | Progress suppression under CI/non-TTY/`NO_COLOR`/`--json`; HTML viewer is a single-file graph export (full Studio UI remains planned). |
| **Phase 3 & 5 — Agent & MCP Intelligence** | `context` (`--profile compact\|standard\|detailed`, `--task`, `--no-tests`), `suggest-location`, `agents init`/`sync` (`--dry-run`), Git working-tree validation, 21 read-only MCP tools (`--tool-profile all\|core`, `detail` levels, `notifications/progress`) | **In Progress (Preview)** | Git modes select changed paths only and evaluate the **current working tree** (`accepted: null` without a compatible complete baseline). |
| **Phase 4.1–4.3 — Session & Incremental Compiler** | Point-in-time `DiscoveryFingerprint`, explicit incomplete `AnalysisInputManifest` (`complete: false`), reverse-dependency invalidation planner, in-memory `oldProgram` syntax reuse for narrow ordinary module edits | **In Progress (Partial)** | Semantic reference extraction, graph building, rules, and baselines always recompute in full; unsupported edits trigger full parse fallback. |
| **Phase 4.4 — Persistent Cache & Indexing** | `.archweave/cache/` (`metadata.json` + up to 5 retained `generations/*.json`), symlink containment, atomic lock-coordinated writes, `index` / `cache` CLI commands, MCP `get_index_status` & `get_cache_status` | **Implemented (Preview)** | Uses the `recompute-semantic-and-architecture` trust model: verified pre-semantic discovery/workspace/compiler-config/input records reuse across processes; semantic & rule checks recompute from live disk. **Phase 4 is NOT complete.** |
| **Phase 4 Remaining** | Cross-process semantic/graph caching, `snapshot` / `drift` CLI & MCP workflows, live `watch` mode, staged/historical Git AST analysis | **Not Implemented** | Internal paginated snapshot storage prototype exists in `@archweave/core`, not exposed as CLI/MCP commands yet. |
| **v1.0.0 Framework Gate** | Dedicated analyzers, entrypoints, enriched graph edges, and rules for **React, Next.js, Vue.js, Nuxt, NestJS, Angular** | **Not Implemented (Detection Only)** | Currently only detects frameworks and exposes adapter contracts. `.vue` SFC parsing, Next.js `"use client"`/`"use server"` boundaries, and NestJS/Angular DI graphs are not built yet. |
| **Distribution & UI** | Published npm packages ([`@archweave`](https://www.npmjs.com/org/archweave)) & **ArchWeave Studio** visual UI | **npm Published (`0.1.0`) / Studio Planned** | All 5 `@archweave/*` preview packages are published at `v0.1.0` on npm; Studio remains planned. |

---

## Quick Start

### Option A: Use via npm (`npx` or Global Install)

Requires **Node.js** `>= 22`.

```bash
# Run directly without global installation
npx @archweave/cli doctor /path/to/your-project
npx @archweave/cli check /path/to/your-project
npx @archweave/cli graph /path/to/your-project --html

# Or install globally
npm install -g @archweave/cli
archweave --help
```

### Option B: Build ArchWeave Locally from Source

- **Node.js** `>= 22`
- **pnpm** `10.15.1`

```bash
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js check
```

### Run on Your Own Project (Non-Destructive Check First)

```bash
# 1. Scan & inspect project discovery/structure without modifying files
node packages/cli/dist/index.js doctor /path/to/your-project

# 2. (Optional) Initialize configuration with an explicit preset
node packages/cli/dist/index.js init /path/to/your-project --preset feature-based --yes

# 3. Evaluate architecture rules & boundaries
node packages/cli/dist/index.js check /path/to/your-project

# 4. Freeze existing debt into a baseline and enforce only new violations
node packages/cli/dist/index.js baseline create /path/to/your-project
node packages/cli/dist/index.js check /path/to/your-project --baseline

# 5. Build persistent index & verify cross-process cache reuse
node packages/cli/dist/index.js index /path/to/your-project
node packages/cli/dist/index.js cache status /path/to/your-project

# 6. Export dependency graph JSON or open an offline interactive HTML viewer
node packages/cli/dist/index.js graph /path/to/your-project --html
node packages/cli/dist/index.js graph /path/to/your-project --output reports/graph.json --html reports/graph.html
```

> **Note for Vite / React apps**: Non-code asset imports such as `.css`, `.svg`, `.png`, or `.json` without bundler/ambient TypeScript resolution currently appear as `Unresolved module` diagnostics in `doctor` (or errors if `no-unresolved-imports` is explicitly enabled) because dedicated bundler/React asset analysis is not implemented yet.

---

## Architecture Presets & Rules

### 9 Supported Presets

| Preset | Typical Structure | Focus |
| --- | --- | --- |
| `feature-based` | `app`, `features/*`, `shared` | Isolates vertical feature slices and enforces public entrypoints |
| `domain-based` | `app`, `domains/*`, `shared`/`kernel` | Separates bounded business domains |
| `feature-sliced-design` | `app`, `pages`, `widgets`, `features`, `entities`, `shared` | Strict hierarchical FSD layer isolation |
| `layered` | `presentation`, `application`, `domain`, `infrastructure` | Classical top-down layer dependencies |
| `clean` | `frameworks`, `adapters`, `use-cases`, `entities` | Dependency rule pointing inward toward entities |
| `hexagonal` | `adapters`, `application`, `ports`, `domain` | Ports-and-adapters isolation |
| `atomic-design` | `pages`, `templates`, `organisms`, `molecules`, `atoms` | UI component hierarchy |
| `type-based` | Role-based directories (`controllers`, `services`, `models`, etc.) | Layer checks by technical role |
| `custom` | User-defined `modules`, `layers`, `boundaries` | Full manual monorepo/slice rules |

### 13 Built-In Rules

- **Boundaries**: `no-forbidden-imports`, `no-layer-violations`, `no-cross-feature-imports`, `no-cross-domain-imports`, `enforce-public-api`, `no-deep-imports`, `restricted-external-dependencies`
- **Dependencies & Complexity**: `no-circular-dependencies`, `no-unresolved-imports`, `max-file-dependencies`, `max-module-dependencies`
- **Naming (RE2JS linear-time safe)**: `file-naming-convention`, `directory-naming-convention`

Example minimal `archweave.config.json`:

```json
{
  "schemaVersion": 1,
  "architecture": {
    "preset": "custom",
    "modules": {
      "ui": ["src/ui/**"],
      "domain": ["src/domain/**"],
      "infra": ["src/infra/**"]
    },
    "boundaries": [
      { "from": "domain", "disallow": ["ui", "infra"], "message": "Domain must stay independent." }
    ]
  },
  "rules": {
    "no-circular-dependencies": "error",
    "no-forbidden-imports": "error",
    "enforce-public-api": "warn"
  }
}
```

---

## CLI Command Reference

All analysis commands share `@archweave/core` services, emit pure machine-readable JSON on `stdout` when `--json` is passed (errors/notices go to `stderr`), and follow uniform exit codes:
- `0`: Success (or `--baseline` with zero new blocking violations)
- `1`: Blocking (`error`) architecture violations detected
- `2`: Invalid configuration/arguments, missing baseline, unknown rule, unsafe symlinked cache path (`index*`/`cache*`), or incomplete analysis

| Category | Command | Purpose |
| --- | --- | --- |
| **Setup & Info** | `init [directory]` | Generate data-only `archweave.config.json` (`--preset`, `-y`/`--yes`/`--non-interactive`, `--json`) |
| | `doctor [directory]` | Validate config (`--config`), inspect baseline compatibility, discovery, and non-enforced candidate observations |
| | `rules list` / `rules explain <ruleId>` | List rules (`--category`, `--json`) or inspect rule docs, JSON option schema, and examples |
| **Graph & Impact** | `scan [directory]` | Full source inventory, symbols, exports, cycles, diagnostics, and persistent cache status (`--json`) |
| | `graph [directory]` | Emit directed `GraphSnapshot` edges and cycles (`--json`, `--output <path>`, `--html [path]` offline viewer) |
| | `search <query> [directory]` | Case-insensitive symbol search across discovered sources |
| | `dependencies <file>` / `dependents <file>` / `impact <file>` | Reachable static dependencies/dependents (`--depth`, `--runtime-only`, `--json`) |
| **Enforcement** | `check [directory]` | Run rules (`--preset`, `--config`, `--baseline [path]`, `--changed`, `--staged`, `--base <ref>`, `--no-progress`, `--json`) |
| | `baseline create [directory]` / `baseline compare [directory]` | Create or diff `.archweave/baseline.json` (`existing`, `new`, `resolved`, `stale`) |
| **Persistent Cache** | `index [directory]` | Build or update `.archweave/cache/` via `AnalysisSession` |
| | `index rebuild [directory]` | Safely clear validated cache and force a clean full rebuild |
| | `index status [directory]` | Inspect cache freshness (`hit`, `partial-hit`, `miss`, `incompatible`, `corrupted`, `unsafe`) without mutating disk |
| | `cache status [directory]` | Inspect schema/tool versions, disk size limits, retained generations, and trust model |
| | `cache clear [directory]` | Safely delete only validated `.archweave/cache/` files; preserves `baseline.json`, `snapshots/`, `AGENTS.md`, config, and sources |
| **Agent & MCP** | `context <query> [directory]` | Task-oriented deterministic context (`--profile compact\|standard\|detailed`, `--task`, `--no-tests`, `--max-files`, `--max-tokens`, `--depth 0..5`, `--impact`, `--ranking-weights`) |
| | `suggest-location [directory]` | Evidence-backed target path candidates (`--package`, `--module`, `--entity-type`, `--name`) |
| | `agents init` / `agents sync [directory]` | Plan and preview (`--dry-run`) or apply managed sections in `AGENTS.md` and local skills |
| | `mcp serve [directory]` | Launch local read-only stdio MCP server (`--tool-profile all\|core`; `stdout` reserved for MCP protocol) |

> **Not implemented in CLI yet**: `snapshot`, `drift`, and `watch`.

---

## Persistent Analysis Cache & Trust Model

ArchWeave stores persistent cache data under `.archweave/cache/`:

```text
.archweave/
├── cache/
│   ├── metadata.json
│   └── generations/
│       └── <generationId>.json   # max 5 retained generations
├── snapshots/                    # internal prototypes only (preserved by cache clear)
└── baseline.json                 # user architecture baseline (preserved by cache clear)
```

### Trust Model: `recompute-semantic-and-architecture`

Persisted cache files are **always treated as untrusted inputs**. A valid SHA-256 `payloadDigest` detects truncation/corruption only — it never authorizes skipping security-critical verification or suppressing architecture violations.

- **Reused Across Separate Processes (Only After Live Filesystem Verification)**:
  - Compatibility headers (`workspaceId`, `CACHE_SCHEMA_VERSION`, `ARCHWEAVE_ANALYZER_VERSION`, `ARCHWEAVE_TYPESCRIPT_VERSION`, `CACHE_GRAPH_SCHEMA_VERSION`, `configDigest`, `adapterCompatibility`)
  - `discovery-inventory` (file list, candidates, ignore files verified against live single-pass walk)
  - `workspace-layout` (manifests verified & parsed directly from verified directories)
  - `compiler-config-mapping` (`tsconfig.json`/`jsconfig.json` assignments verified without per-file probing)
  - `input-manifest` (explicitly `complete: false`) and `source-fingerprints` (verified via bounded symlink-safe hashing and positive/negative resolution probes)
- **Always Recomputed Across Separate Processes**:
  - Live TypeScript `Program`, `TypeChecker`, and `SourceFile` instances (never serialized to JSON)
  - Syntax trees, module resolutions, semantic references, graph relationships, architecture classifications, rule evaluations (`check`), and baseline comparisons
  - Complete source file contents are **never** written into `.archweave/cache/`

### Storage & Safety Bounds

- `2 MiB` max `metadata.json`, `32 MiB` max per-generation record, `64 MiB` max aggregate cache size, `256` max cache directory entries, `5` max retained generations.
- Strict runtime schema validation (rejects unexpected keys and tampered `inputManifest.complete = true`).
- `realpathSync.native`, `O_NOFOLLOW`, and ancestor `lstat` symlink checks prevent escapes outside the workspace root.
- Concurrent processes coordinate via `.publish.lock` (30 s stale timeout) and atomic temp-file (`rename`) writes with `.tmp-<pid>-<uuid>` stale cleanup (60 s).
- `archweave cache clear` aborts (`exit 2`) if `.archweave/cache` is a symlink or contains unexpected user files.

See [docs/SECURITY.md](docs/SECURITY.md) and [docs/adr/0006-persistent-analysis-cache.md](docs/adr/0006-persistent-analysis-cache.md).

---

## MCP Server & Agent Integration

Register ArchWeave with Codex CLI (via npm or local build):

```bash
# Via published npm CLI or standalone MCP package
codex mcp add archweave -- npx -y @archweave/cli mcp serve "/absolute/path/to/workspace"
# Or directly via @archweave/mcp:
codex mcp add archweave -- npx -y @archweave/mcp "/absolute/path/to/workspace"

# Or from local source build (after pnpm build)
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

### 21 Registered Read-Only Tools (`--tool-profile all|core`)

- **Core profile (11 essential daily tools under `--tool-profile core`)**: `get_project_overview`, `refresh_project`, `get_architecture`, `get_violations`, `search_symbols`, `get_context_pack`, `get_dependencies`, `get_dependents`, `suggest_file_location`, `validate_changes`, `get_index_status`
- **Additional specialized tools (enabled by default under `--tool-profile all`)**: `get_workspace_packages`, `get_frameworks`, `get_rules`, `get_symbol`, `get_module_context`, `analyze_impact`, `get_dependency_path`, `get_baseline_status`, `get_similar_modules`, `get_cache_status`

Payload-heavy tools support `detail: "compact" | "standard" | "detailed"` (default `"standard"`), `get_context_pack`/`get_module_context` support `profile`, and analysis-backed tools emit standard monotonic MCP `notifications/progress` when `_meta.progressToken` is supplied. See [docs/MCP_SPEC.md](docs/MCP_SPEC.md).

> **Internal cache writes note**: All 21 tools carry `readOnlyHint: true`, exclude cache-deletion commands, and never modify source files, configuration, or baselines. Running analysis tools through `AnalysisSession` may publish/update validated records in `.archweave/cache/`. `get_index_status` and `get_cache_status` inspect cache state passively without mutating any files.

---

## Monorepo Packages (`npm`: [`@archweave`](https://www.npmjs.com/org/archweave))

| Package | Path | npm | Role |
| --- | --- | --- | --- |
| `@archweave/core` | [packages/core](packages/core) | [npm](https://www.npmjs.com/package/@archweave/core) | Discovery, graph engine, rule engine, baselines, context, Git selection, `AnalysisSession`, persistent cache, offline HTML graph export (strictly independent of CLI & adapters) |
| `@archweave/language-adapters` | [packages/language-adapters](packages/language-adapters) | [npm](https://www.npmjs.com/package/@archweave/language-adapters) | Built-in JS/TS and framework adapter registry composition |
| `@archweave/framework-adapters` | [packages/framework-adapters](packages/framework-adapters) | [npm](https://www.npmjs.com/package/@archweave/framework-adapters) | Detection-only framework signatures & adapter rule contracts |
| `@archweave/cli` | [packages/cli](packages/cli) | [npm](https://www.npmjs.com/package/@archweave/cli) | Commander CLI entrypoint (`archweave`) & `--json` / human / HTML formatters |
| `@archweave/mcp` | [packages/mcp](packages/mcp) | [npm](https://www.npmjs.com/package/@archweave/mcp) | Read-only stdio MCP server (`archweave-mcp`) with bounded projections & sensitive-path redaction |

---

## Benchmarks & Verification

Full local verification (Windows x64, Node `v22.18.0`, pnpm `10.15.1`):

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint        # Biome check across 200 files: 0 errors, 0 warnings
pnpm test        # 42 test files passed (221 tests passed)
node packages/cli/dist/index.js check
```

### Phase 5 MCP Token Efficiency & Context Benchmark Summary

Measured locally (Windows x64, Node `v22.18.0`) on the 15-file TypeScript fixture ([docs/BENCHMARKS.md](docs/BENCHMARKS.md); token figures use `Math.ceil(chars / 4)`, not a model BPE tokenizer):

- **MCP responses (22-call suite)**: `75,957 B` (`~18,999` heuristic tokens, `160,110 B` wire) in pre-Phase-5 baseline dropped to **`38,306 B`** (`~9,584`, **`-49.6%`**) under default `standard-all` and **`23,829 B`** (`~5,965`, **`-68.6%`**) under `compact-all`. `--tool-profile core` reduces exposed definitions from `21` (`11,167 B`) to `11` (`6,303 B`, **`-44.2%`** vs baseline `11,293 B`).
- **Context retrieval (`tasks.json`, `k=5`)**: curated recall@5 improved from `0.917` to **`1.000`** (`precision@5`: `0.600` -> **`0.667`**), and `profile-compact` averages **`2,448 B`** (`~612` heuristic tokens, `-58.3%`); across 7 realistic coding-agent tasks (`realistic-tasks.json`), `profile-standard` achieves **`recall@5 = 1.000`** and `profile-compact` averages **`2,979.57 B`** (`~745` heuristic tokens).

### Phase 4.4 Persistent Cache Cross-Process Benchmark Summary

Measured in separate Node child processes across 120-source and 1,000-source synthetic 8-package TypeScript workspaces (3 runs each, `equivalentToFullAnalysis: true` in every scenario — full results in [measurement-phase44-win32.json](benchmarks/persistent-cache/measurement-phase44-win32.json)):

| Fixture Size | Scenario | Median Session Time | Reused Inputs | Invalidated Inputs | Recomputed Inputs | Cache Size |
| --- | --- | --- | --- | --- | --- | --- |
| **120 sources** | Cold without cache (`disabled`) | `447.26 ms` | `0` | `0` | `120` | `0 B` |
| **120 sources** | Valid persistent cache (`hit`) | `457.87 ms` | `173` | `0` | `173` | `115,985 B` |
| **120 sources** | Partial invalidation (`partial-hit`) | `537.96 ms` | `159` | `14` | `173` | `231,603 B` |
| **1,000 sources** | Cold without cache (`disabled`) | `2,216.58 ms` | `0` | `0` | `1,000` | `0 B` |
| **1,000 sources** | Valid persistent cache (`hit`) | `2,359.89 ms` | `1,053` | `0` | `1,053` | `870,953 B` |
| **1,000 sources** | Partial invalidation (`partial-hit`) | `2,284.05 ms` | `929` | `124` | `1,053` | `1,741,539 B` |

> **Honest measurement interpretation**: Under `recompute-semantic-and-architecture`, separate OS processes intentionally recompute TypeScript compilation, semantic references, graphs, and architecture rules rather than trusting serialized semantic records from disk. Consequently, warm cross-process runs remain near parity with cold latency while eliminating redundant discovery walks/config probes and verifying input integrity deterministically. These synthetic benchmarks do not claim general real-world speedups.

---

## Known Limitations

- **Framework support is incomplete before `v1.0.0`**: React, Next.js, Vue.js, Nuxt, NestJS, and Angular have detection and adapter contracts only; `.vue` SFCs are not parsed, and dedicated framework semantics/rules remain open.
- **Persistent semantic reuse across processes is not implemented**: Cross-process runs reuse verified pre-semantic records (`discovery`, `workspace`, `compiler-config-mapping`, `input-manifest`, `source-fingerprints`), while semantic and rule evaluation always rerun from live files.
- **Point-in-time verification**: Freshness and cache verification are bounded point-in-time checks (`2 MiB`/file, `100,000` entries, depth `64`, `256 MiB` fingerprint budget), not an atomic OS filesystem lock against concurrent external mutations.
- **Git validation evaluates current working tree**: `--changed`, `--staged`, and `--base` select paths from Git, but rule checking runs against current disk contents; `accepted` becomes `null` for deleted, renamed-from, redacted, or uncovered paths without a compatible complete baseline.
- **Pending tools**: `snapshot`, `drift`, `watch`, and ArchWeave Studio are not implemented.

---

## Documentation & ADRs

- **Specifications & Status**: [Implementation Status](IMPLEMENTATION_STATUS.md) · [Roadmap](docs/ROADMAP.md) · [Product](docs/PRODUCT.md) · [Architecture](docs/ARCHITECTURE.md) · [Specification](docs/SPECIFICATION.md)
- **Reference Guides**: [CLI Spec](docs/CLI_SPEC.md) · [Configuration](docs/CONFIGURATION.md) · [Rule Engine](docs/RULE_ENGINE.md) · [Graph Schema](docs/GRAPH_SCHEMA.md) · [Plugin & Adapter API](docs/PLUGIN_API.md)
- **Security, Context & MCP**: [Security](docs/SECURITY.md) · [MCP Spec](docs/MCP_SPEC.md) · [Context Retrieval](docs/CONTEXT.md) · [Agent Workflows](docs/AGENTS.md) · [Testing](docs/TESTING.md) · [Benchmarks](docs/BENCHMARKS.md)
- **ADRs**:
  - [0001 Adapter Boundary](docs/adr/0001-adapter-boundary.md)
  - [0002 Workspace Evidence](docs/adr/0002-workspace-evidence.md)
  - [0003 Architecture Enforcement & Baselines](docs/adr/0003-architecture-enforcement-and-baselines.md)
  - [0004 Agent Intelligence](docs/adr/0004-agent-intelligence.md)
  - [0005 Analysis Inputs](docs/adr/0005-analysis-inputs.md)
  - [0006 Persistent Analysis Cache](docs/adr/0006-persistent-analysis-cache.md)

Licensed under the [MIT License](LICENSE).
