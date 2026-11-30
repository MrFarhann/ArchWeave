# MCP server

Session verification tracks discovery inputs and compiler reads and resolution probes; supported source edits reuse parsed source trees and may pass a matching old compiler program to TypeScript; semantic extraction and rule evaluation still run in full. Unsupported changes trigger full fallback. Persistent caching, semantic-record reuse, and snapshot/drift MCP tools are not yet available. A custom registry's stability attestation includes its callbacks and all their inputs.

The core session also exposes a partial, explicitly incomplete input manifest for verified generations. This is not a new MCP tool and does not establish incremental safety.

ArchWeave's preview stdio server is read-only and calls shared core services. After building, start it with `node packages/cli/dist/index.js mcp serve <workspace>`. The process uses stdout for the MCP protocol; do not send other output there.

For Codex, build ArchWeave and register the local server using absolute paths (replace the placeholders for your installation and target workspace):

```bash
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

Codex's [official MCP configuration guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) documents the `codex mcp add <name> -- <stdio command>` form and `config.toml` alternatives. Adapt path syntax for your operating system. This command configures a client; it does not publish or install an npm package.

The 19 tools are `refresh_project`, `get_project_overview`, `get_workspace_packages`, `get_frameworks`, `get_architecture`, `get_rules`, `get_violations`, `search_symbols`, `get_symbol`, `get_context_pack`, `get_module_context`, `get_dependencies`, `get_dependents`, `analyze_impact`, `get_dependency_path`, `get_baseline_status`, `suggest_file_location`, `get_similar_modules`, and `validate_changes`. Consult tool schemas for arguments and limits.

The first call creates a workspace snapshot. Later analysis requests verify a bounded content fingerprint and reanalyze when it changes; supported ordinary module modifications may reuse compiler inputs, with full fallback otherwise. `refresh_project` on unchanged inputs forces full parsing; it refreshes changed inputs using the same conservative selection. `freshly-analyzed` denotes matching fingerprints around the scan and `fresh` denotes a matching fingerprint before cached reuse. Completeness is reported separately. If verification cannot be established, analysis-dependent MCP calls fail rather than present a stale result as current. This is a point-in-time check: changes after verification, filesystem races, and changes that revert between observations cannot be ruled out. There is no file watching or semantic-record incremental index. Responses are bounded, and may be truncated or rejected if too large. Repository text is untrusted data.

Verification traverses discovery directories and tracks the compiler's actual file and directory probes, including missing candidates. It does not recursively fingerprint dependency or generated trees; files read there are individually tracked. The discovery walk and tracked probes each have bounds, including 100,000 entries and a 256 MiB content-hashing budget; discovery depth is limited to 64. Files over 4 MiB are tracked by metadata because built-in analysis readers reject them. Large or unreadable inputs can still prevent verification. Known sensitive names and version-control internals are excluded; unknown secret filenames cannot be recognized reliably. The input tracker retains digests and paths rather than source contents; the session compiler cache separately retains source text, syntax trees and the current compiler programs in memory. Its direct references to the preceding cache generation are dropped after construction. Custom core session registries are unverified unless the caller explicitly attests that their callbacks and inputs are stable for the session; MCP uses its own built-in registries.

`validate_changes` selects Git paths at call time and uses verified working-tree analysis. It does not analyze the index or historical commit and conservatively returns no acceptance decision. Baseline results refer to the architecture baseline, not the chosen Git commit. Unavailable introduced violations are `null`. See [agent workflows](AGENTS.md) and [context](CONTEXT.md).
