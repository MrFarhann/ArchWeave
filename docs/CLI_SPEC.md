# CLI specification

The CLI calls shared `@archweave/core` services without duplicating analysis logic. After `pnpm build`, invoke `node packages/cli/dist/index.js <command>` or `--help`.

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

## Exit codes and output streams

- `0`: Successful execution without blocking (`error`) violations (or with `--baseline`, zero new blocking violations).
- `1`: Blocking (`error`) architecture violations detected (`check`, `check --baseline`, `baseline compare`).
- `2`: Execution error, invalid configuration/CLI argument, missing/invalid baseline, unknown rule, or incomplete analysis (`category: "incomplete"`).

When `--json` is passed, `stdout` emits only valid JSON; operational notices and errors use `stderr`.
