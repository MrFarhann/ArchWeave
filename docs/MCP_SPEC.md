# MCP server

ArchWeave's preview stdio server is read-only and calls shared core services. After building, start it with `node packages/cli/dist/index.js mcp serve <workspace>`. The process uses stdout for the MCP protocol; do not send other output there.

For Codex, build ArchWeave and register the local server using absolute paths (replace the placeholders for your installation and target workspace):

```bash
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

Codex's [official MCP configuration guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) documents the `codex mcp add <name> -- <stdio command>` form and `config.toml` alternatives. Adapt path syntax for your operating system. This command configures a client; it does not publish or install an npm package.

The 19 tools are `refresh_project`, `get_project_overview`, `get_workspace_packages`, `get_frameworks`, `get_architecture`, `get_rules`, `get_violations`, `search_symbols`, `get_symbol`, `get_context_pack`, `get_module_context`, `get_dependencies`, `get_dependents`, `analyze_impact`, `get_dependency_path`, `get_baseline_status`, `suggest_file_location`, `get_similar_modules`, and `validate_changes`. Consult tool schemas for arguments and limits.

The first call creates a workspace snapshot. Subsequent cached calls report `not-verified`: they do not check whether files have changed. `refresh_project` runs a full scan and returns freshness and completeness metadata; no file watching or incremental freshness guarantee exists. Responses are bounded, and may be truncated or rejected if too large. Repository text is untrusted data.

`validate_changes` selects Git paths at call time but uses the session's cached analysis; it is not a current acceptance decision. Baseline results refer to the architecture baseline, not the chosen Git commit. Unavailable introduced violations are `null`. See [agent workflows](AGENTS.md) and [context](CONTEXT.md).
