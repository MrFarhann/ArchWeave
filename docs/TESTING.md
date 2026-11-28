# Testing

The target strategy combines unit tests for parsing, resolution, graph algorithms, rules, configuration, context ranking, and cache invalidation with realistic integration fixtures for projects and monorepos. Framework adapters require dedicated fixtures and integration tests; framework detection tests alone are insufficient.

End-to-end tests should exercise CLI output and exit codes, architecture checks, and MCP when implemented. Incremental results must match full analysis. CI should test supported operating systems and runtime versions where practical. Record actual commands and outcomes in [implementation status](../IMPLEMENTATION_STATUS.md); do not infer completeness from a passing narrow test suite.
