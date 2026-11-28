# CLI specification

The preview CLI calls shared core services. After `pnpm build`, invoke `node packages/cli/dist/index.js <command>` or use `--help` for current options. Commands accept `--json` for structured output.

| Command | Preview behavior |
| --- | --- |
| `init [directory]` | Creates `archweave.config.json` with schema version 1; it does not overwrite a file or set up architecture rules. It also reports package detections. |
| `doctor [directory]` | Reports discovered files, workspace detections, and diagnostics. |
| `scan [directory]` | Returns source analysis, partial semantics, diagnostics, cycles, and workspace data. |
| `graph [directory]` | Includes a graph snapshot in JSON; human output lists source dependency edges. |
| `search <query> [directory]` | Searches discovered symbol names by case-insensitive substring. |
| `dependencies <file> [directory]` | Shows reachable static file dependencies with paths. |
| `dependents <file> [directory]` | Shows reachable static file dependents with paths. |
| `impact <file> [directory]` | Shows potential static dependents, not a complete runtime impact assessment. |

File queries use workspace-relative discovered source files, accept `--depth` from 0 to 100 (defaults: 1 for dependencies/dependents, 3 for impact), and support `--runtime-only`. They follow file import and re-export edges; unresolved imports and relationships outside discovery are not traversed.

Configuration and execution errors return exit code 2. Analysis with a diagnostic marked `category: "incomplete"` also returns 2 while still printing the report, including JSON when requested. `init` aborts without creating a configuration if analysis is incomplete. Enforcement and its violation exit code are not implemented. JSON schemas are preview APIs and may evolve.
