# MCP server

ArchWeave's preview stdio server is read-only and calls shared core services. After building, start it with `node packages/cli/dist/index.js mcp serve <workspace>`. The process uses stdout for the MCP protocol; do not send other output there.

For Codex, build ArchWeave and register the local server using absolute paths (replace the placeholders for your installation and target workspace):

```bash
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

Codex's [official MCP configuration guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) documents the `codex mcp add <name> -- <stdio command>` form and `config.toml` alternatives. Adapt path syntax for your operating system. This command configures a client; it does not publish or install an npm package.

The 19 tools are `refresh_project`, `get_project_overview`, `get_workspace_packages`, `get_frameworks`, `get_architecture`, `get_rules`, `get_violations`, `search_symbols`, `get_symbol`, `get_context_pack`, `get_module_context`, `get_dependencies`, `get_dependents`, `analyze_impact`, `get_dependency_path`, `get_baseline_status`, `suggest_file_location`, `get_similar_modules`, and `validate_changes`. Consult tool schemas for arguments and limits.

The first call creates a workspace snapshot. Later analysis requests verify a bounded content fingerprint and run a full scan when it changes; `refresh_project` forces a full scan. `freshly-analyzed` denotes matching fingerprints around the scan and `fresh` denotes a matching fingerprint before cached reuse. Completeness is reported separately. If verification cannot be established, analysis-dependent MCP calls fail rather than present a stale result as current. This is a point-in-time check: changes after verification, filesystem races, and changes that revert between observations cannot be ruled out. There is no file watching or incremental indexing. Responses are bounded, and may be truncated or rejected if too large. Repository text is untrusted data.

Verification traverses a conservative input superset, including dependency trees, with limits of 100,000 entries, depth 64, and 256 MiB of hashed content. Files over 4 MiB are tracked by metadata because the built-in analysis readers reject them; shrinking one into the readable range triggers a content check. Large or unreadable trees can still prevent MCP analysis even if the analyzer itself could run. Known sensitive names and version-control internals are excluded; unknown secret filenames cannot be recognized reliably. Only an aggregate digest is retained in memory. Custom core session registries are unverified unless the caller explicitly attests that their callbacks and inputs are stable for the session; MCP uses its own built-in registries.

`validate_changes` selects Git paths at call time and uses verified working-tree analysis. It does not analyze the index or historical commit and conservatively returns no acceptance decision. Baseline results refer to the architecture baseline, not the chosen Git commit. Unavailable introduced violations are `null`. See [agent workflows](AGENTS.md) and [context](CONTEXT.md).
