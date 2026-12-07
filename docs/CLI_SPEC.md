# CLI specification

The CLI calls shared `@archweave/core` services (`AnalysisSession`, persistent cache storage/verification, and workspace checks) without duplicating analysis logic. Invoke via `npx @archweave/cli <command>` (or global `archweave <command>` once published/linked) or from a local source build after `pnpm build` with `node packages/cli/dist/index.js <command>` or `--help`.

Analysis-backed CLI commands (`index`, `index rebuild`, `scan`, `graph`, `check`, `context`, `impact`, `search`, `dependencies`, `dependents`, and `mcp serve`) use `AnalysisSession` with `.archweave/cache/` enabled under the untrusted-cache trust model (`recompute-semantic-and-architecture`): independently verified discovery, workspace layout, compiler-config mappings, and input fingerprints can be reused across processes, while semantic analysis, dependency graphs, and architecture rule evaluations are recomputed from live source files.

`snapshot`, `drift`, and `watch` commands are not yet available. Internal paginated snapshot storage remains a prototype and is not bound to CLI snapshot commands.

## Commands

| Command | Behavior |
| --- | --- |
| `init [directory]` | Creates `archweave.config.json` without overwriting existing files. Supports `--preset <preset>`, `--yes` / `--non-interactive`, and `--json`. Never prompts when stdin is non-TTY or `--json`/`--yes`/`--preset` is given. Aborts with exit 2 on incomplete analysis. |
| `doctor [directory]` | Validates configuration (`--config`), checks baseline compatibility, lists discovered files, workspace packages, adapter detections, incomplete diagnostics, and non-enforced structural observations. |
| `check [directory]` | Evaluates configured architecture rules and boundaries. Supports `--json`, `--no-progress`, `--baseline [path]`, `--preset <preset>`, `--config <path>`, and Git modes (`--changed`, `--staged`, `--base <ref>`). |
| `rules list` | Lists registered rules (`id`, `category`, `defaultSeverity`, `description`). Supports `--category` and `--json`. |
| `rules explain <ruleId>` | Displays rule documentation, rationale, runtime option schema, and examples. Supports `--json`. Exits `2` for unknown rules. |
| `baseline create [directory]` | Writes a baseline snapshot (default `.archweave/baseline.json` or `--output` / `--baseline` / `config.baseline`). Refuses incomplete scans (`exit 2`). |
| `baseline compare [directory]` | Compares current violations against a stored baseline (`existing`, `new`, `resolved`, `stale`, and config compatibility). |
| `scan [directory]` | Emits source analysis, partial semantics, diagnostics, cycles, and workspace data. Supports `--json` and `--no-progress`. |
| `graph [directory]` | Includes serialized `GraphSnapshot` in JSON; human output lists dependency edges. Supports `--json`, `-o, --output <path>` (write JSON safely inside the workspace), `--html [path]` (write a self-contained offline interactive HTML graph viewer; defaults to `.archweave/graph.html`), and `--no-progress`. |
| `search <query> [directory]` | Case-insensitive substring search of discovered symbols. Supports `--json` and `--no-progress`. |
| `dependencies <file> [directory]` | Reachable static file dependencies (`--depth 0..100`, `--runtime-only`, `--json`, `--no-progress`). |
| `dependents <file> [directory]` | Reachable static file dependents (`--depth 0..100`, `--runtime-only`, `--json`, `--no-progress`). |
| `impact <file> [directory]` | Potential static dependents with shortest paths (`--depth 0..100`, `--runtime-only`, `--json`, `--no-progress`). |
| `context <query> [directory]` | Task-oriented deterministic context retrieval with `--profile <compact\|standard\|detailed>`, `--task <auto\|edit\|add-feature\|refactor\|fix-violation\|investigate-dependency>`, `--no-tests`, `--max-files`, estimated `--max-tokens`, `--depth 0..5`, `--impact`, `--ranking-weights <json>`, `--no-progress`, and `--json`. Multi-hop traversal has a 10,000-node per-direction cap and reports truncation. |
| `suggest-location [directory]` | Suggests evidence-backed candidates using `--package`, `--module`, `--entity-type`, `--name`, `--json`, and `--no-progress`; does not create files. |
| `agents init` / `agents sync [directory]` | Plans and applies managed `AGENTS.md` and project skill updates. `--dry-run` previews without writing; human output shows the diff before writes. With `--json`, output contains the diff and result; use `--dry-run --json` for a machine-readable preview. |
| `index [directory]` | Builds or incrementally updates `.archweave/cache/` via `AnalysisSession`. Supports `--json`, `--no-progress`, `--config <path>`, `--preset <preset>`. |
| `index rebuild [directory]` | Safely clears validated `.archweave/cache/` files and forces a full rebuild via `AnalysisSession`. Supports `--json`, `--no-progress`, `--config <path>`, `--preset <preset>`. |
| `index status [directory]` | Inspects `.archweave/cache/` compatibility, input freshness (`hit`, `partial-hit`, `miss`, `incompatible`, `corrupted`, `unsafe`), and record categories without mutating files. Supports `--json`, `--config <path>`, `--preset <preset>`. |
| `cache status [directory]` | Reports `.archweave/cache/` schema/tool versions, aggregate size, limits, retained generations, validation status, and trust model without mutating files. Supports `--json`, `--config <path>`, `--preset <preset>`. |
| `cache clear [directory]` | Safely deletes only validated ArchWeave-owned files inside `.archweave/cache/`, preserving `baseline.json`, `snapshots/`, `AGENTS.md`, config, and sources. Refuses symlinks or unexpected entries (`exit 2`). Supports `--json`. |
| `mcp serve [directory]` | Starts the read-only local stdio MCP server; supports `--tool-profile <all\|core>`. Protocol output uses stdout; errors use stderr. |

## Graph Export & Offline HTML Viewer

`archweave graph [directory]` writes directly to `stdout` by default (`Edges` summary in human mode, or full `GraphSnapshot` + analysis JSON with `--json`). To write files safely inside the workspace:

- **`-o, --output <path>`**: Writes the full JSON graph payload (`{ ...analysis, graph, cache, execution }`) to a workspace-relative path.
- **`--html [path]`**: Generates a deterministic, self-contained, offline interactive HTML dependency graph viewer (defaults to `.archweave/graph.html` when passed without a path).
- **Interactive capabilities**: Switch between **Files** and **Packages** views, toggle **Clustered Flow** vs **Force Settled** layouts, search/filter by group/cycles/violations, isolate a selected node's 1-hop neighborhood, and inspect outgoing dependencies, incoming dependents, rule violations, cycles, and declared symbols.
- **Safety & containment**: Output paths must remain workspace-relative and are rejected (`exit 2`) if they use `..`, target sensitive paths (`.env*`, `.git`, `.ssh`, key files), target `.archweave/cache` or `.archweave/snapshots`, or traverse symlinks. Generated HTML sets a strict CSP (`default-src 'none'`), makes zero external requests, escapes JSON script boundaries, and never renders repository strings via `innerHTML`.

## Progress Reporting & Human Output Formatting

- **Core-driven stages**: CLI commands subscribe to `@archweave/core` `AnalysisProgressEvent` updates (`workspace-discovery`, `cache-verification`, `input-tracking`, `source-parsing`, `dependency-resolution`, `graph-construction`, `architecture-classification`, `rule-evaluation`, `freshness-verification`, `snapshot-publication`). No fake percentages or timer-interpolated progress are generated; indeterminate stages render a lightweight spinner (`|` `/` `-` `\\` under Windows/ASCII, braille/Unicode only when ANSI-safe).
- **`stderr` only & clean line teardown**: Live progress renders on a single `stderr` line (cleared before command output or on `SIGINT`/`SIGTERM`), never writing to `stdout`.
- **Automatic suppression**: Interactive progress is automatically disabled when `--json` is passed, `--no-progress` is given, `stderr` is not a TTY, `CI` environment variables are set, or `TERM=dumb`. ANSI escape sequences (`\x1b[...]`) are omitted when `NO_COLOR` is set or ANSI output is unsupported.
- **Structured human reports**: Human mode groups output under consistent aligned sections (`ArchWeave · <Title>`, key-value summary sections, violations/diagnostics/hint blocks) while preserving machine-readable grep anchors where documented (`Index status: <status>`, `status=<status>`).

## Exit codes and output streams

- `0`: Successful execution without blocking (`error`) violations (or with `--baseline`, zero new blocking violations).
- `1`: Blocking (`error`) architecture violations detected (`check`, `check --baseline`, `baseline compare`).
- `2`: Execution error, invalid configuration/CLI argument, missing/invalid baseline, unknown rule, unsafe/symlinked cache target (`index*`, `cache*`), or incomplete analysis (`category: "incomplete"`).

When `--json` is passed, `stdout` emits only valid JSON; progress rendering is disabled and operational notices/errors use `stderr`.
