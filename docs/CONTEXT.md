# Context retrieval

`archweave context <query> [directory]` ranks discovered files deterministically using explicit target files, path/basename signals, architecture slice labels, symbol matches, resolved static dependencies, optional dependents, and filename-based test matches. It never returns source file contents or executes project code.

## Profiles and Budgets

Core `buildContext` and CLI/MCP surfaces support explicit **context retrieval profiles** (`profile: 'compact' | 'standard' | 'detailed'`, CLI `--profile <profile>`, MCP `get_context_pack`/`get_module_context` `profile`):

| Profile | Intended Use | `maxFiles` | `maxTokens` Budget (Heuristic) | `traversalDepth` | `includeTests` Default | `effectiveRules` | `relevanceReason` & `score` | Static `limitations` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`compact`** | Targeted, low-complexity tasks where reduced context (without tests or per-file metadata) is acceptable | `6` | `1,500` | `1` | `false` | Omitted (`false`; boundary constraints still summarized) | Omitted (`false`) | Warning-only (omits static disclaimers unless incomplete/truncated) |
| **`standard`** | Safe general-purpose default for coding agents (MCP `get_context_pack` / `get_module_context` default) | `12` | `4,000` | `1` (`2` for dependency investigation) | `true` | Active rules only (`severity !== 'off'`) | `relevanceReason` kept, `score` omitted | Warning-only |
| **`detailed`** | Complex architecture investigations requiring deeper traversal, scores, `'off'` overrides, and full disclaimers | `20` | `8,000` | `2` | `true` | All rules including `'off'` overrides | Both kept | Static + warning limitations |

When `profile` is omitted in direct `@archweave/core` `buildContext` calls or `archweave context`, backward-compatible Phase 3 defaults are preserved (`maxFiles=12`, `maxTokens=4000`, `includeTests=true`, `includeImpact=false` unless requested or overridden by explicit `taskKind`, plus `effectiveRules: true`, `relevanceReason`, `score`, and static `limitations`). In MCP (`get_context_pack` and `get_module_context`), omitting `profile` defaults to **`standard`**, while MCP envelope verbosity is controlled separately by `detail` (see [MCP specification](MCP_SPEC.md) — `detail` and `profile` never override one another). Note that `compact` omits repetitive `effectiveRules`, empty `namingConventions`, `score`, `relevanceReason`, and static disclaimers, while always retaining compact `boundaryConstraints`, `violations`, and incomplete/truncation warnings.

## Fine-Grained Metadata Controls (`minimal-metadata`)

Programmatic `@archweave/core` callers can further trim per-file metadata without switching away from `standard` ranking/budgets using `ContextRetrievalRequest` flags (`includeReasons: false`, `includeScores: false`, `includeEffectiveRules: false`, `includeLimitations: false` — evaluated as `minimal-metadata` in [benchmarks](BENCHMARKS.md)):

- **Omitted**: `files[].relevanceReason`, `files[].score`, `files[].effectiveRules` (when `false`), and static `limitations` disclaimers.
- **Preserved**: Ranked `files` (plus `module`/`layer`/`feature`/`domain`/`isPublicApi`/`isInternal` and applicable `namingConventions`), `boundaryConstraints` (including boundary rule IDs and severities), `violations` (`ruleId`, `severity`, location, `fingerprint`), `affectedModules` (when `includeImpact: true`), `relatedTests`, `symbols`, `truncated`, `tokenEstimate`, and dynamic incomplete/traversal-truncation `limitations`.

`minimal-metadata` remains a benchmark/programmatic flag combination rather than the default or a fourth profile because omitting `effectiveRules` hides non-boundary active rule IDs/severities (such as `enforce-public-api` or `no-circular-dependencies` when no active violation exists) and omitting `relevanceReason` removes per-file dependency/dependent relationship explanations.

## Task-Oriented Ranking (`taskKind`)

Callers can pass `taskKind` (`--task` in CLI, `taskKind` in `get_context_pack` / `ContextRetrievalRequest`): `auto` (default), `edit`, `add-feature`, `refactor`, `fix-violation`, or `investigate-dependency`. Under `auto`, `buildContext` classifies task intent deterministically from query keywords (for example `"fix ... violation"`, `"refactor ..."`, `"dependents/impact/trace"`, `"add/create ... feature"`).

- **`fix-violation`**: boosts discovered files carrying active rule findings in the current check report.
- **`refactor`**: defaults `includeImpact: true`, prioritizes public API entrypoints and direct callers of explicit targets.
- **`investigate-dependency`**: defaults `includeImpact: true` and `traversalDepth: 2` (except under `compact`), boosting direct callers of explicit target files.
- **`add-feature`**: boosts non-test public API barrels (`index.*`) within matching modules/features/domains.
- **Signal hygiene**: natural-language English stopwords (`in`, `of`, `and`, `for`, `the`, etc.) are ignored during substring matching when substantive query terms exist; non-matching directory hits in `__tests__`/`*.test.*` files are attenuated unless the query requests tests, reducing test-file displacement of direct code dependencies. Zero `rankingWeights` always yields `files: []`.

## Token Estimation and Caveats

Every `BuiltContextBundle` reports both `estimatedTokens` (`Math.ceil(JSON.stringify(result).length / 4)`) and `tokenEstimate: { estimatedTokens, budgetTokens, chars, bytes, method: 'json-chars-div-4-heuristic' }`. The figure uses the deterministic UTF-16 character length divided by 4 heuristic — it is **not** a model-specific BPE tokenizer count. Results are explicitly marked `truncated: true` if file count, character/token budget, or the 10,000-node per-direction multi-hop graph cap is hit.

Scores are deterministic ranking signals, not probabilities. Related tests are selected by heuristic filename matching and may be absent or noisy. Static graph and compiler analysis remain partial; custom rule regexes and configuration prose are omitted.

`suggest-location` and MCP's `suggest_file_location` and `get_similar_modules` use existing structural evidence; a suggestion does not create a file or guarantee policy compliance. No embeddings, remote model, or external service are used.
