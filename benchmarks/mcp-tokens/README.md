# MCP token and payload benchmark

This synthetic benchmark spawns `@archweave/mcp` over stdio against the curated 15-file TypeScript fixture (`benchmarks/context-retrieval/fixture`) with initialized Git history, a created `.archweave/baseline.json`, and a working-tree modification in `src/features/checkout/checkout.ts`.

From the repository root after `pnpm build`:

```bash
node benchmarks/mcp-tokens/run.mjs --detail standard
node benchmarks/mcp-tokens/run.mjs --matrix --out benchmarks/mcp-tokens/after-matrix-win32.json
```

The runner measures both `tools/list` schema definitions and a 22-call representative tool workload (`all`) or 12-call workload (`core`), reporting:

- `totalDefinitionBytes` and `estimatedTokensHeuristic` (`Math.ceil(chars / 4)`) across registered MCP tool definitions.
- `structuredBytes`, `textContentBytes`, `wireResultBytes` (full JSON-RPC payload containing both `structuredContent` and mirrored JSON text `content`), and single-representation `estimatedContextTokensHeuristic` (`Math.ceil(chars / 4)`).
- Deltas relative to [baseline-before-win32.json](baseline-before-win32.json), captured on the pre-Phase-5 commit (`bc56efa`) before any Phase 5 edits.

Token counts use the deterministic `chars / 4` JSON serialization heuristic, not a model-specific BPE tokenizer. Wire byte totals reflect SDK dual-representation envelopes (`structuredContent` + `content` text block) preserved for MCP client interoperability.
