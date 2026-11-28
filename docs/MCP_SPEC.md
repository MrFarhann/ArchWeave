# MCP specification

The planned local MCP interface should expose real indexed project data through the same engine used by the CLI, including workspace overview, dependencies, architecture diagnostics, context retrieval, and impact analysis. Responses should be bounded, explainable, and include source references where available. Paths must be restricted to the configured workspace, and repository text is untrusted data, not agent instructions.

MCP availability and supported tools must be verified against the [implementation status](../IMPLEMENTATION_STATUS.md); this document does not imply a server is currently implemented.
