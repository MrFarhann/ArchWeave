# `@archweave/mcp`

Read-only stdio Model Context Protocol (MCP) server for ArchWeave — exposing bounded, deterministic JavaScript/TypeScript architecture inspection, task-oriented context packs, dependency/impact analysis, persistent cache telemetry, and Git working-tree change validation to AI coding agents.

> **Preview Status (`0.1.0`)**: JavaScript and TypeScript analysis is active; React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide **detection only** before `v1.0.0`. ArchWeave never executes analyzed code or installs target dependencies.

---

## Requirements

- **Node.js** `>= 22`

## Running Over Stdio

Via `npx` directly:

```bash
npx -y @archweave/mcp /path/to/workspace
npx -y @archweave/mcp /path/to/workspace --tool-profile core
```

Or via `@archweave/cli`:

```bash
npx -y @archweave/cli mcp serve /path/to/workspace --tool-profile all
```

### Client Configuration (`mcp_config.json` / Codex CLI)

```bash
codex mcp add archweave -- npx -y @archweave/mcp "/absolute/path/to/workspace" --tool-profile core
```

```json
{
  "mcpServers": {
    "archweave": {
      "command": "npx",
      "args": ["-y", "@archweave/mcp", ".", "--tool-profile", "core"]
    }
  }
}
```

Protocol messages own `stdout`; operational errors write to `stderr`.

---

## Tool Profiles (`--tool-profile all | core`)

- **`all` (default, 21 read-only tools)**: Exposes the full inspection catalog.
- **`core` (11 essential tools)**: Reduces `tools/list` definition overhead for token-constrained agent setups.

| Tool | Tier | Default Options | Summary |
| --- | --- | --- | --- |
| `get_project_overview` | `core` | `{}` | Workspace file, symbol, dependency, package, violation, and diagnostic counts |
| `refresh_project` | `core` | `{}` | Force fresh workspace rescan and update the session snapshot |
| `get_architecture` | `core` | `limit=20`, `file?`, `detail=standard` | Workspace architecture summary or single-file classification/constraints |
| `get_violations` | `core` | `limit=20`, `detail=standard` | Current rule violations ignoring baseline suppression |
| `search_symbols` | `core` | `query`, `limit=20`, `detail=standard` | Case-insensitive substring symbol search |
| `get_context_pack` | `core` | `profile=standard`, `detail?`, `taskKind?` | Task-ranked file and architecture context without source text |
| `get_dependencies` | `core` | `file`, `depth=1`, `limit=20`, `detail=standard` | Static outgoing file dependencies |
| `get_dependents` | `core` | `file`, `depth=1`, `limit=20`, `detail=standard` | Static incoming dependent files |
| `suggest_file_location` | `core` | `maxResults=5` | Evidence-backed destination path suggestions (non-mutating) |
| `validate_changes` | `core` | `mode=changed`, `depth=3`, `limit=20`, `useBaseline=false`, `detail=standard` | Git-selected path validation against the current working tree |
| `get_index_status` | `core` | `detail=standard` | Passive read-only persistent index freshness and metrics |
| `get_workspace_packages` | `specialized` | `limit=20` | Workspace package list and dependency counts |
| `get_frameworks` | `specialized` | `limit=20`, `detail=standard` | Detection-only framework adapters per package |
| `get_rules` | `specialized` | `limit=20`, `detail=standard` | Rule IDs, activity, and schemas (`detailed`) |
| `get_symbol` | `specialized` | `id` | Look up one symbol by current snapshot ID |
| `get_module_context` | `specialized` | `profile=standard`, `detail?`, `file \| module \| query` | Convenience wrapper over `get_context_pack` |
| `analyze_impact` | `specialized` | `file`, `depth=1`, `limit=20`, `detail=standard` | Compatibility alias of `get_dependents` |
| `get_dependency_path` | `specialized` | `from`, `to`, `depth=5`, `detail=standard` | Shortest static dependency path between two files |
| `get_baseline_status` | `specialized` | `{}` | Compare `.archweave/baseline.json` against current snapshot |
| `get_similar_modules` | `specialized` | `maxResults=5`, selector | Heuristic structural similarity across workspace slices |
| `get_cache_status` | `specialized` | `detail=standard` | Passive inspection of `.archweave/cache/` metadata, limits, and generations |

---

## Response Detail (`detail`), Context `profile`, and Safety Guarantees

- **Independent `detail` vs `profile`**: `detail` (`compact | standard | detailed`, default `standard`) controls the `analysis` envelope and non-context tool verbosity; `profile` (`compact | standard | detailed`, default `standard` in `get_context_pack` / `get_module_context`) controls context ranking budgets, `includeTests`, `includeImpact`, and per-file metadata. Neither overrides the other.
- **Progress notifications**: Supplying `_meta.progressToken` emits sanitized, monotonic `notifications/progress` events across both legacy (`2025`) and modern (`2026-07-28`) MCP protocol negotiation modes.
- **Safety invariants**: Sensitive paths (`.env*`, `.git`, `.ssh`, key files) are redacted, `256 KiB` response caps are enforced, unverifiable workspaces fail closed (`freshness === 'not-verified'`), `complete: false` warnings are never stripped, and `validate_changes` explicitly sets `accepted: null` when staged/historical acceptance is unavailable.
- **Internal cache writes**: While all 21 tools set `readOnlyHint: true` and never touch source code, config, or baselines, running analysis-backed tools via `AnalysisSession` may publish validated records under `.archweave/cache/` (`recompute-semantic-and-architecture` trust model). `get_index_status` and `get_cache_status` inspect cache state passively without writing files.

## Documentation

- [MCP Specification](https://github.com/MrFarhann/ArchWeave/blob/main/docs/MCP_SPEC.md)
- [Context Retrieval](https://github.com/MrFarhann/ArchWeave/blob/main/docs/CONTEXT.md)
- [Security & Trust Model](https://github.com/MrFarhann/ArchWeave/blob/main/docs/SECURITY.md)

MIT License — Copyright (c) 2026 Farhan
