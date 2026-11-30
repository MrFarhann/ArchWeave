# ADR 0005: Bounded input verification and conservative reuse

Status: provisional; Phase 4 is incomplete.

Source and workspace discovery use a bounded fingerprint of candidate inputs and directory entry counts. Compiler hosts separately track actual reads and file and directory probes, including missing resolution candidates, without recursively hashing dependency or generated trees. Consumed declarations, manifests, configuration and baseline inputs must still invalidate reuse. Failure to verify prevents MCP from serving a snapshot as current; verification is point-in-time and is not a filesystem lock. Custom registry stability attestation includes all callback inputs.

Changes currently cause full analysis. The reverse-dependency planner requires an explicitly complete input and semantic dependency inventory before a caller could use it for reuse; no current session makes that claim. A snapshot projection and local storage prototype has partial graph evidence, and its caller-supplied source fingerprint is not bound to the session. Its digest is not authentication. These prototypes do not provide the requested index, cache, snapshot, or drift commands.

Next, build and validate a complete manifest tied to the verified session, including framework and custom inputs and negative resolution dependencies. Then integrate conservative incremental analysis with full-analysis equivalence tests, followed by a versioned untrusted persistent cache and its recovery tests. Bind snapshot capture to the verified manifest before exposing snapshot or drift commands.
