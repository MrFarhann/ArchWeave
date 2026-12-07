# `@archweave/cli`

Local-first, deterministic architecture analysis, boundary enforcement, dependency graph export (JSON and offline HTML), task-oriented agent context, persistent indexing, and read-only MCP server for JavaScript and TypeScript single projects and monorepos.

ArchWeave never executes analyzed project source code, installs project dependencies, runs lifecycle scripts, or calls external AI APIs.

> **Preview Status (`0.1.0`)**: JavaScript and TypeScript static/semantic analysis, presets, rules, baselines, persistent cache (`recompute-semantic-and-architecture`), CLI, and MCP preview are implemented. React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide **detection only** (`.vue` SFC parsing and dedicated framework semantic rules are not implemented yet and are required before `v1.0.0`).

---

## Requirements

- **Node.js** `>= 22`

## Installation & Usage

Run without installing globally via `npx`:

```bash
npx @archweave/cli doctor .
```

Or install globally / as a dev dependency:

```bash
npm install -g @archweave/cli
archweave --help
```

```bash
npm install --save-dev @archweave/cli
npx archweave check
```

---

## Quick Start

```bash
# 1. Inspect project discovery, packages, and structural candidates (non-destructive)
npx @archweave/cli doctor .

# 2. (Optional) Initialize a data-only archweave.config.json with a preset
npx @archweave/cli init . --preset feature-based --yes

# 3. Evaluate configured architecture rules and boundaries
npx @archweave/cli check .

# 4. Freeze existing violations into a baseline and block only new ones in CI
npx @archweave/cli baseline create .
npx @archweave/cli check . --baseline

# 5. Export dependency graph JSON or an interactive offline HTML viewer
npx @archweave/cli graph . --html
npx @archweave/cli graph . --output reports/graph.json --html reports/graph.html

# 6. Build/inspect persistent cross-process pre-semantic cache (.archweave/cache/)
npx @archweave/cli index .
npx @archweave/cli cache status .
```

---

## CLI Command Reference

All analysis commands emit valid JSON on `stdout` when `--json` is passed (progress and notices write to `stderr`) and use standardized exit codes:

- `0`: Success (or `--baseline` with zero new blocking `error` violations)
- `1`: Blocking (`error`) architecture violations detected
- `2`: Execution error, invalid configuration/arguments, missing baseline, unknown rule, unsafe symlinked cache/output path, or incomplete analysis (`category: "incomplete"`)

| Command | Description & Key Flags |
| --- | --- |
| `archweave init [directory]` | Create `archweave.config.json` (`--preset <preset>`, `-y`/`--yes`/`--non-interactive`, `--json`, `--no-progress`) |
| `archweave doctor [directory]` | Validate config (`--config <path>`), baseline compatibility, discovery, and non-enforced candidate observations (`--json`) |
| `archweave check [directory]` | Evaluate rules (`--preset <preset>`, `--config <path>`, `--baseline [path]`, `--changed`, `--staged`, `--base <ref>`, `--json`, `--no-progress`) |
| `archweave rules list` | List built-in and registered rules (`--category <cat>`, `--json`) |
| `archweave rules explain <ruleId>` | Show rule rationale, JSON option schema, and examples (`--json`) |
| `archweave baseline create [directory]` | Write `.archweave/baseline.json` (`-o`/`--output`, `--baseline`, `--config`, `--preset`, `--json`) |
| `archweave baseline compare [directory]` | Compare current violations against baseline (`-b`/`--baseline`, `--config`, `--preset`, `--json`) |
| `archweave scan [directory]` | Emit source inventory, partial semantics, diagnostics, and cycles (`--json`, `--no-progress`) |
| `archweave graph [directory]` | Emit `GraphSnapshot` edges/cycles or save files (`--json`, `-o`/`--output <path>`, `--html [path]` defaulting to `.archweave/graph.html`, `--no-progress`) |
| `archweave search <query> [directory]` | Case-insensitive symbol search across discovered files (`--json`, `--no-progress`) |
| `archweave dependencies <file> [directory]` | Reachable static outgoing dependencies (`--depth 0..100`, `--runtime-only`, `--json`) |
| `archweave dependents <file> [directory]` | Reachable static incoming dependents (`--depth 0..100`, `--runtime-only`, `--json`) |
| `archweave impact <file> [directory]` | Potentially affected dependents with shortest static paths (`--depth 0..100`, `--runtime-only`, `--json`) |
| `archweave context <query> [directory]` | Deterministic task context (`--profile compact\|standard\|detailed`, `--task auto\|edit\|add-feature\|refactor\|fix-violation\|investigate-dependency`, `--no-tests`, `--max-files`, `--max-tokens`, `--depth 0..5`, `--impact`, `--ranking-weights <json>`, `--json`) |
| `archweave suggest-location [directory]` | Suggest target paths (`--package`, `--module`, `--entity-type`, `--name`, `--json`) without creating files |
| `archweave agents init` / `agents sync [directory]` | Preview (`--dry-run`) or apply managed ArchWeave sections in `AGENTS.md` and `.agents/skills/archweave/SKILL.md` (`--json`) |
| `archweave index [directory]` | Build or update `.archweave/cache/` (`--config`, `--preset`, `--json`, `--no-progress`) |
| `archweave index rebuild [directory]` | Safely clear validated cache and rebuild from scratch (`--config`, `--preset`, `--json`) |
| `archweave index status [directory]` | Inspect cache freshness (`hit`, `partial-hit`, `miss`, `incompatible`, `corrupted`, `unsafe`) without mutating disk (`--json`) |
| `archweave cache status [directory]` | Inspect cache schema versions, limits, retained generations, and trust model (`--json`) |
| `archweave cache clear [directory]` | Safely delete only validated `.archweave/cache/` files while preserving `baseline.json`, `snapshots/`, `AGENTS.md`, config, and source files (`--json`) |
| `archweave mcp serve [directory]` | Start the read-only stdio MCP server (`--tool-profile all\|core`) |

> **Offline Graph Viewer (`--html`)**: Generates a single deterministic HTML file (`Content-Security-Policy: default-src 'none'`, no external CDN requests, no `innerHTML` on repository text) with interactive **Files** / **Packages** views, **Clustered Flow** / **Force Settled** layouts, search/filters, 1-hop neighborhood isolation, and symbol/violation/cycle inspectors.
>
> **Unimplemented commands**: `snapshot`, `drift`, and `watch` are not yet available.

---

## Presets & Built-In Rules

### 9 Architecture Presets
`feature-based`, `domain-based`, `feature-sliced-design`, `layered`, `clean`, `hexagonal`, `atomic-design`, `type-based`, `custom`.

### 13 Built-In Rules
- **Boundaries**: `no-forbidden-imports`, `no-layer-violations`, `no-cross-feature-imports`, `no-cross-domain-imports`, `enforce-public-api`, `no-deep-imports`, `restricted-external-dependencies`
- **Dependencies & Complexity**: `no-circular-dependencies`, `no-unresolved-imports`, `max-file-dependencies`, `max-module-dependencies`
- **Naming (RE2JS linear-time safe)**: `file-naming-convention`, `directory-naming-convention`

---

## MCP Server Integration for AI Coding Agents

Use `--tool-profile core` (11 essential tools) for token-constrained workflows or `--tool-profile all` (21 tools, default).

```bash
# Codex CLI
codex mcp add archweave -- npx -y @archweave/cli mcp serve "/absolute/path/to/workspace"
```

Generic `mcp_config.json`:

```json
{
  "mcpServers": {
    "archweave": {
      "command": "npx",
      "args": ["-y", "@archweave/cli", "mcp", "serve", ".", "--tool-profile", "core"]
    }
  }
}
```

## Documentation & Security

See the full repository documentation on GitHub:
- [Repository README](https://github.com/MrFarhann/ArchWeave#readme)
- [CLI Specification](https://github.com/MrFarhann/ArchWeave/blob/main/docs/CLI_SPEC.md)
- [MCP Specification](https://github.com/MrFarhann/ArchWeave/blob/main/docs/MCP_SPEC.md)
- [Context Retrieval](https://github.com/MrFarhann/ArchWeave/blob/main/docs/CONTEXT.md)
- [Security & Trust Model](https://github.com/MrFarhann/ArchWeave/blob/main/docs/SECURITY.md)

MIT License — Copyright (c) 2026 Farhan
