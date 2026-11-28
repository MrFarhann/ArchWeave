# Rule engine

The rule engine and enforcement commands are not implemented. The planned engine evaluates shared graph and architecture models with configurable severity and package-specific or workspace-wide policies. Intended rules include dependency boundaries, cycles, unresolved imports, and public API enforcement. Findings should identify evidence, location, severity, and remediation; baselines should distinguish existing findings from new ones.

The next milestone is to define and validate a data-only rule schema, then implement an initial file or package dependency-boundary rule against the existing shared graph. It should report a deterministic finding with the source, target, rule, and evidence; honor explicit workspace or package scope; distinguish unresolved dependencies from confirmed violations; and expose results through CLI JSON and meaningful fixture-backed tests. This is planned work, not a current capability. Cycle, public API, framework-specific rules, and baselines follow once the shared engine is established.

Framework adapters may contribute rules, while evaluation, configuration, and diagnostics remain shared. Existing graph module nodes are created only where static import/export evidence exists; they are not a complete module model. Consult [implementation status](../IMPLEMENTATION_STATUS.md) before relying on a rule.
