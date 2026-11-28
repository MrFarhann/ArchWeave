# MCP specification (Phase 3 Planned)

**Status**: Public TypeScript contracts are defined in `@archweave/core` (`src/contracts/phase3.ts`). The MCP server (`@archweave/mcp`) and Agent Context Engine are **not yet implemented** and are targeted as the next milestone (Phase 3).

## Planned Phase 3 capabilities

1. **MCP Server (`@archweave/mcp`)**: Local stdio MCP server exposing shared `@archweave/core` intelligence (never duplicating core analysis or rule evaluation).
2. **Agent Context Engine**: Architecture-aware context retrieval returning bounded, scored `ContextBundle` payloads (`ContextRetrievalRequest`, `ContextFileEntry`, active boundary constraints).
3. **Impact analysis over MCP**: Exposes static dependency/dependent paths and architectural boundary impact for candidate edits.
4. **Agent instruction & `AGENTS.md` synchronization**: Generates deterministic architecture constraints (`AgentInstructionSyncPlan`) derived from `archweave.config.json` and workspace packages.
5. **Agent Skills generation**: Emits package-scoped agent skill specs (`AgentSkillGenerationSpec`) encoding layer/boundary rules and verification commands.
6. **Post-modification validation**: Evaluates agent edits (`PostModificationValidationReport`) against `archweave check` / baseline rules to catch introduced violations immediately.

## Security invariants

- All responses must be bounded, explainable, and restricted to the canonical workspace root (`realpathSync.native` containment).
- Repository files, comments, and configurations remain untrusted data, never agent instructions.
- Consult [implementation status](../IMPLEMENTATION_STATUS.md) for current implementation state.
