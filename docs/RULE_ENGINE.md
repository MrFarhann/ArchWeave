# Rule engine

The planned rule engine evaluates shared graph and architecture models with configurable severity and package-specific or workspace-wide policies. Intended rules include dependency boundaries, cycles, unresolved imports, and public API enforcement. Findings should identify evidence, location, severity, and remediation; baselines should distinguish existing findings from new ones.

Framework adapters may contribute rules, while evaluation, configuration, and diagnostics remain shared. Consult [implementation status](../IMPLEMENTATION_STATUS.md) before relying on a rule.
