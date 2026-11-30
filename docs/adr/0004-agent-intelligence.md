# ADR 0004: Evidence-backed agent intelligence

Status: accepted for the preview.

The CLI and MCP use shared core analysis rather than separate implementations. An MCP session may reuse its last full analysis after a bounded content fingerprint verifies the inputs; changed inputs trigger reanalysis, with conservative syntax-tree and eligible compiler-program reuse for supported source modifications and full fallback otherwise. Unverifiable snapshots are not served as current by MCP. This check is point-in-time and cannot lock the filesystem. Context and location suggestions are deterministic ranking aids based on available static evidence, with limits and uncertainty surfaced to callers.

Git selects changed paths; architecture validation examines the current working tree. Without actual historical analysis, only a compatible, complete architecture baseline can establish baseline-relative new violations. Missing comparisons are represented as unknown, not as an empty list.

Project agent guidance is generated in managed sections with previews and user-content preservation. Existing output files are replaced atomically one at a time, not as a cross-file transaction. CI remains an independent enforcement mechanism.
