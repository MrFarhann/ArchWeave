# MCP server

`mcp serve` hosts a shared `AnalysisSession` with `.archweave/cache/` integration under the untrusted-cache trust model (`recompute-semantic-and-architecture`): across fresh MCP server starts, independently verified discovery, workspace layout, compiler-config mappings, and input fingerprints can be reused, while TypeScript semantic analysis, dependency graphs, and architecture rule evaluations always recompute from live files. Within a running MCP session, supported ordinary module edits reuse parsed compiler syntax trees (`oldProgram`); unsupported changes trigger full fallback.

The server exposes **21 read-only inspection/analysis tools** (`--tool-profile all`, default) or **11 essential daily tools** (`--tool-profile core`). Snapshot/drift MCP tools are not yet available. No cache-clearing or filesystem-deletion tools are exposed over MCP.

> **SDK protocol note**: Verified against `@modelcontextprotocol/server@2.4.0` and `@modelcontextprotocol/client@2.4.0`, MCP exposes no protocol-level deferred tool-loading or server-side tool grouping mechanism in `tools/list` (all `enabled: true` tools are returned eagerly). Rather than adding a non-standard wrapper or dynamic meta-tool indirection, ArchWeave keeps the 21-tool surface intact by default and offers `--tool-profile core` (`createMcpServer(root, { toolProfile: 'core' })`) for token-constrained workflows.

**Internal cache writes documented**: While all 21 MCP tools carry `readOnlyHint: true` and do not mutate project source files, configuration, or baselines, running analysis-backed tools (`get_project_overview`, `refresh_project`, `get_violations`, etc.) through `AnalysisSession` may publish or update validated generation records under `.archweave/cache/` (`metadata.json` and `generations/<generationId>.json`) with atomic lock-coordinated writes. Calling `get_index_status` or `get_cache_status` inspects `.archweave/cache/` passively without creating or mutating cache files.

Start the stdio server via npm (`npx -y @archweave/mcp` / `npx -y @archweave/cli mcp serve`) or from a local build after `pnpm build`:

```bash
# From local build
node packages/cli/dist/index.js mcp serve <workspace> [--tool-profile all|core]

# Or via published npm binary
npx -y @archweave/mcp <workspace> [--tool-profile all|core]
```

Protocol messages own `stdout`; errors use `stderr`. For Codex CLI registration:

```bash
codex mcp add archweave -- npx -y @archweave/cli mcp serve "/absolute/path/to/workspace"
# Or from local source build:
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

## Tool Catalog and Audit (`MCP_TOOL_CATALOG`)

| Tool | Tier | Input Defaults & Profile Support | Purpose & Overlap Notes |
| --- | --- | --- | --- |
| `get_project_overview` | `core` | `{}` | Entry-point workspace file, symbol, dependency, package, violation, and diagnostic counts. |
| `refresh_project` | `core` | `{}` | Force fresh workspace rescan and publish updated snapshot. |
| `get_architecture` | `core` | `limit=20`, `file?`, `detail=standard` | Workspace architecture summary or single-file classification/constraints (`profile` forwarded for file scope). |
| `get_violations` | `core` | `limit=20`, `detail=standard` | Active rule violations ignoring baseline suppression (`compact` omits `column` and `fingerprint`). |
| `search_symbols` | `core` | `query`, `limit=20`, `detail=standard` | Case-insensitive symbol substring search (`compact` returns `{name, kind, file, line}`). |
| `get_context_pack` | `core` | `profile=standard`, `detail?`, `taskKind?` | Task-ranked architectural context without source text; `profile` controls retrieval budgets (`compact`/`standard`/`detailed`) and `detail` independently controls the MCP `analysis` envelope. |
| `get_dependencies` | `core` | `file`, `depth=1`, `limit=20`, `detail=standard` | Outgoing static dependencies (`compact` file names only; `standard` hop edges; `detailed` full `GraphPath` + limit). |
| `get_dependents` | `core` | `file`, `depth=1`, `limit=20`, `detail=standard` | Incoming static dependents (`compact`/`standard`/`detailed`). |
| `suggest_file_location` | `core` | `maxResults=5` | Candidate destination paths from architecture policy and existing files (non-mutating). |
| `validate_changes` | `core` | `mode=changed`, `depth=3`, `limit=20`, `useBaseline=false`, `detail=standard` | Git path selection vs current working-tree analysis (`accepted: null`, baseline counts always included; full baseline lists only in `detailed`). |
| `get_index_status` | `core` | `detail=standard` | Read-only persistent index freshness, compatibility, and metrics without duplicating `reusedRecords` in `standard`/`compact`. |
| `get_workspace_packages` | `specialized` | `limit=20` | Monorepo package list and dependency counts. |
| `get_frameworks` | `specialized` | `limit=20`, `detail=standard` | Detection-only framework adapters (`compact` omits evidence arrays; `standard` caps 5; `detailed` caps 20). |
| `get_rules` | `specialized` | `limit=20`, `detail=standard` | Rule IDs and activity (`compact` omits descriptions; `detailed` adds full docs and schema). |
| `get_symbol` | `specialized` | `id` | Lookup single symbol by ephemeral snapshot ID. |
| `get_module_context` | `specialized` | `profile=standard`, `detail?`, `file \| module \| query` | Convenience wrapper over `get_context_pack` retained for backward compatibility; `profile` and `detail` are independent. |
| `analyze_impact` | `specialized` | `file`, `depth=1`, `limit=20`, `detail=standard` | Explicit compatibility alias of `get_dependents` (non-exhaustive static analysis). |
| `get_dependency_path` | `specialized` | `from`, `to`, `depth=5`, `detail=standard` | Static path between two files (`compact` hops + file list; `standard` compact edges; `detailed` full graph objects). |
| `get_baseline_status` | `specialized` | `{}` | Read `.archweave/baseline.json` and compare counts against snapshot. |
| `get_similar_modules` | `specialized` | `maxResults=5`, one input selector | Heuristic structural similarity across workspace slices. |
| `get_cache_status` | `specialized` | `detail=standard` | Read-only cache directory metadata and trust model; `detailed` adds full version header, record breakdown, and generation history. |

## Tool Profiles (`all` vs `core`)

- **`--tool-profile all` (default)**: Backward-compatible full surface exposing all **21 read-only tools**.
- **`--tool-profile core`**: Token-constrained surface exposing **11 essential daily tools** (`get_project_overview`, `refresh_project`, `get_architecture`, `get_violations`, `search_symbols`, `get_context_pack`, `get_dependencies`, `get_dependents`, `suggest_file_location`, `validate_changes`, `get_index_status`).
- **Capabilities unavailable under `--tool-profile core` (10 specialized tools)**:
  - `get_workspace_packages` — monorepo package list and dependency counts.
  - `get_frameworks` — detection-only framework adapters and evidence per package.
  - `get_rules` — full rule catalog, activity flags, and rule option schemas.
  - `get_symbol` — single-symbol lookup by ephemeral snapshot ID.
  - `get_module_context` — convenience wrapper over `get_context_pack` (use `get_context_pack` under `core`).
  - `analyze_impact` — compatibility alias of `get_dependents` (use `get_dependents` under `core`).
  - `get_dependency_path` — shortest static path between two discovered files.
  - `get_baseline_status` — standalone `.archweave/baseline.json` comparison outside `validate_changes`.
  - `get_similar_modules` — structural similarity lookup across workspace slices.
  - `get_cache_status` — detailed `.archweave/cache/` schema headers, limits, and retained generation history (`get_index_status` remains available in `core`).

Use `--tool-profile all` (the default) whenever any of these specialized capabilities are required.

## MCP Response Detail (`detail`) vs Context Retrieval Profile (`profile`)

ArchWeave keeps **MCP response detail** (`detail`) and **context retrieval profile** (`profile`) distinct so they do not accidentally override one another:

- **MCP response detail (`detail: 'compact' | 'standard' | 'detailed'`, default `'standard'`)**: Controls the outer MCP `analysis` envelope and field projections on non-context tools (`get_architecture`, `get_frameworks`, `get_rules`, `get_violations`, `search_symbols`, `get_dependencies`, `get_dependents`, `analyze_impact`, `get_dependency_path`, `validate_changes`, `get_index_status`, `get_cache_status`) as well as the `analysis` envelope of `get_context_pack` and `get_module_context`.
  - `compact` and `standard` use a compact `analysis` envelope (`freshness`, `complete`, `execution.analysisMode`, `cache.{status,hit,compatible}`, `sensitivePathsRedacted`, plus `incompleteWarning` whenever `complete === false`) and omit static boilerplate `limitations` lists when no incomplete/truncation/staged caveats apply.
  - `detailed` preserves the full pre-Phase-5 `analysis` envelope (`analyzedAt`, all `execution` counters, full `cache` record breakdown, and static `limitations`) alongside expanded tool payloads.
- **Context retrieval profile (`profile: 'compact' | 'standard' | 'detailed'`, default `'standard'` on `get_context_pack` and `get_module_context`)**: Controls `@archweave/core` `buildContext` budgets (`maxFiles`, `maxTokens`, `traversalDepth`), `includeTests`, `includeImpact`, and per-file context metadata (`effectiveRules`, `relevanceReason`, `score`, `limitations`). See [context retrieval](CONTEXT.md).
- **Non-override guarantees**:
  - Passing `detail` to `get_context_pack` or `get_module_context` **never** overrides `profile` (which defaults to `'standard'` when omitted).
  - Passing `profile` **never** overrides an explicit `detail` parameter; only when `detail` is omitted on `get_context_pack` or `get_module_context` does the MCP `analysis` envelope default to match `profile` for backward compatibility.
  - Note that `get_architecture` (with `file`) formats a single-file classification/constraint lookup and accepts `detail` only (not multi-file `profile` retrieval).
- **Invariants**: Safety guarantees are never relaxed in `compact` or `standard`: `complete: false`, `incompleteWarning`, `sensitivePathsRedacted`, `validate_changes` staged-analysis caveats, `accepted: null`, and the `256 KiB` maximum serialized response limit remain strictly enforced. Both `structuredContent` and JSON-serialized `content[0].text` remain emitted for SDK/client compatibility across protocol eras; benchmarks measure both single-representation context size and wire totals explicitly.

## Progress Reporting (`notifications/progress`)

When an MCP client supplies `_meta.progressToken` on tool calls (supported in both `legacy` 2025 and `modern` 2026-07-28 protocol eras via `@modelcontextprotocol/client` `callTool(..., { onprogress })`), session-backed tools and `validate_changes` forward Core `AnalysisSession` lifecycle events as monotonic `notifications/progress` messages without exposing sensitive paths or fabricated percentages. When no `progressToken` is sent, zero progress notifications are emitted.

## Verification & Freshness Guarantees

The first call creates a workspace snapshot. Later analysis requests verify a bounded content fingerprint and reanalyze when it changes; supported ordinary module modifications may reuse compiler inputs, with full fallback otherwise. `refresh_project` on unchanged inputs forces full parsing. `freshly-analyzed` denotes matching fingerprints around the scan and `fresh` denotes a matching fingerprint before cached reuse. If verification cannot be established, analysis-dependent MCP calls fail rather than present a stale result as current.

Verification enforces a 100,000-entry walk limit, depth 64, 2 MiB max single-file read size (4 MiB tracking cutoff), and 256 MiB content-hashing budget. `validate_changes` selects Git paths at call time and evaluates the current working tree only. See [agent workflows](AGENTS.md) and [context](CONTEXT.md).
