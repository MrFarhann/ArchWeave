# CLI specification

The CLI calls shared `@archweave/core` services without duplicating analysis logic. After `pnpm build`, invoke `node packages/cli/dist/index.js <command>` or `--help`.

Index, cache, snapshot, drift, and watch commands are not yet available. Direct analysis commands do not use a persistent cache or incremental reanalysis; `mcp serve` hosts the in-memory session described below.

The core session's partial verified input manifest and internal paginated snapshot storage do not change the available CLI commands; snapshot capture is not yet bound to a verified generation.

## Commands

| Command | Behavior |
| --- | --- |
| `init [directory]` | Creates `archweave.config.json` without overwriting existing files. Supports `--preset <preset>`, `--yes` / `--non-interactive`, and `--json`. Never prompts when stdin is non-TTY or `--json`/`--yes`/`--preset` is given. Aborts with exit 2 on incomplete analysis. |
| `doctor [directory]` | Validates configuration (`--config`), checks baseline compatibility, lists discovered files, workspace packages, adapter detections, incomplete diagnostics, and non-enforced structural observations. |
| `check [directory]` | Evaluates configured architecture rules and boundaries. Supports `--json`, `--baseline [path]`, `--preset <preset>`, and `--config <path>`. |
| `rules list` | Lists registered rules (`id`, `category`, `defaultSeverity`, `description`). Supports `--category` and `--json`. |
| `rules explain <ruleId>` | Displays rule documentation, rationale, runtime option schema, and examples. Supports `--json`. Exits `2` for unknown rules. |
| `baseline create [directory]` | Writes a baseline snapshot (default `.archweave/baseline.json` or `--output` / `--baseline` / `config.baseline`). Refuses incomplete scans (`exit 2`). |
| `baseline compare [directory]` | Compares current violations against a stored baseline (`existing`, `new`, `resolved`, `stale`, and config compatibility). |
| `scan [directory]` | Emits source analysis, partial semantics, diagnostics, cycles, and workspace data. |
| `graph [directory]` | Includes serialized `GraphSnapshot` in JSON; human output lists dependency edges. |
| `search <query> [directory]` | Case-insensitive substring search of discovered symbols. |
| `dependencies <file> [directory]` | Reachable static file dependencies (`--depth 0..100`, `--runtime-only`). |
| `dependents <file> [directory]` | Reachable static file dependents (`--depth 0..100`, `--runtime-only`). |
| `impact <file> [directory]` | Potential static dependents with shortest paths (`--depth 0..100`, `--runtime-only`). |
| `context <query> [directory]` | Deterministic task context with `--max-files`, estimated `--max-tokens`, `--depth 0..5` (default 1), optional `--impact`, `--ranking-weights <json>`, and `--json`. Depth 0 disables static graph expansion; `--impact` includes potential static dependents. Multi-hop traversal has a 10,000-node per-direction cap and reports truncation. |
| `suggest-location [directory]` | Suggests evidence-backed candidates using `--package`, `--module`, `--entity-type`, and `--name`; does not create files. |
| `agents init` / `agents sync` | Plans and applies managed `AGENTS.md` and project skill updates. `--dry-run` previews without writing; human output shows the diff before writes. With `--json`, output contains the diff and result; use `--dry-run --json` for a machine-readable preview. |
| `mcp serve [directory]` | Starts the read-only local stdio MCP server; protocol output uses stdout. |

`check` also supports exactly one of `--changed`, `--staged`, or `--base <ref>`. Git selects paths; rule evaluation and exit status still use the **current working tree**, not the staged index or historical commit. Changed-file findings include direct and static-dependent reasons; they are not necessarily new. New findings are reported only relative to a compatible, complete architecture baseline; without one, the change report uses `null` for introduced violations. `changesFullyAssessed` describes current graph coverage for selected, non-redacted paths; `accepted` is `null` if paths are redacted, deleted, renamed, or otherwise absent from that graph, unless a known blocking failure already gives `false`. Staged acceptance is unavailable. Sensitive Git paths are redacted with a count. Deleted or renamed-from files may lack current graph impact.

`index`, `cache`, `watch`, `snapshot`, and `drift` commands are not implemented. When the in-memory MCP fingerprint changes, supported source edits may reuse compiler inputs while semantic records are recomputed; other changes fall back to full analysis. This is not a persistent cache or semantic-record incremental index.

## Exit codes and output streams

- `0`: Successful execution without blocking (`error`) violations (or with `--baseline`, zero new blocking violations).
- `1`: Blocking (`error`) architecture violations detected (`check`, `check --baseline`, `baseline compare`).
- `2`: Execution error, invalid configuration/CLI argument, missing/invalid baseline, unknown rule, or incomplete analysis (`category: "incomplete"`).

When `--json` is passed, `stdout` emits only valid JSON; operational notices and errors use `stderr`.
