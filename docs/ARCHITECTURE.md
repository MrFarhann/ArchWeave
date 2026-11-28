# Architecture

The intended architecture separates a framework-independent analysis engine from composable framework adapters and delivery interfaces such as CLI and MCP. Adapters contribute detection, discovery, analysis, relationships, entry points, diagnostics, rules, and context; common graph operations and policy evaluation belong in the core. Interfaces call the same services instead of duplicating analysis.

Workspace discovery should identify packages independently and select all applicable adapters for each. A Next.js package can use JavaScript or TypeScript, React, and Next.js adapters; a Nuxt package can similarly compose language, Vue, and Nuxt adapters. Internal package dependencies belong in a unified workspace graph. Cross-application runtime relationships require explicit configuration or reliable static evidence.

This is the target design, not a claim that every capability exists. [ADR 0001](adr/0001-adapter-boundary.md) records the boundary; [implementation status](../IMPLEMENTATION_STATUS.md) tracks delivery.
