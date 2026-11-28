# ADR 0003: Explicit-only architecture enforcement and line-independent baselines

Status: accepted.

## Context

Static analysis tools that automatically enforce inferred architectural conventions surprise teams with unexpected CI failures, while violation baselines keyed to line numbers break whenever unrelated edits shift lines above an existing issue.

## Decision

1. Keep structural detection (`inspectArchitectureCandidates`) strictly separate from enforcement (`evaluateArchitecture`). No preset or rule is enforced without explicit configuration in `archweave.config.json` (or explicit CLI flags such as `--preset`).
2. Compute violation fingerprints from canonical normalized identity tuples (`ruleId`, `file`, `target`, `specifier`, `edgeKind`, `fingerprintKey`, and deterministic occurrence index) without source `line`, `column`, or absolute machine root paths.
3. Enforce configuration precedence deterministically: `preset defaults -> workspace architecture/rules -> package policies -> ordered path overrides`.
4. Track baseline configuration compatibility via normalized configuration digests while reporting `existing`, `new`, `resolved`, and `stale` entries cleanly, and never suppress newly introduced blocking violations.

## Consequences

Teams can adopt ArchWeave incrementally on legacy repositories using baselines without brittle line-number churn, and framework adapters can contribute rules through `RuleRegistry` without silently activating unconfigured rules.
