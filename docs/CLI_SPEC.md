# CLI specification

The intended CLI exposes shared analysis services to humans and automation. Initial commands are planned for project initialization, diagnostics, scanning, graph inspection, and search. Subsequent commands should expose validation, rules, baselines, dependencies, impact, context, and an MCP server. Structured JSON should be stable and suitable for automation; errors should identify their cause and corrective action.

Target exit codes are 0 for success, 1 for blocking architecture violations, and 2 for execution or configuration failures. Individual commands and options are not guaranteed until documented as implemented in the [status](../IMPLEMENTATION_STATUS.md).
