# Security

Treat analyzed repositories, configuration, source comments, and documentation as untrusted data. The preview analyzes locally; it does not execute analyzed source, install its dependencies, run its lifecycle scripts, or require an external AI service. Agent-facing repository text must not be treated as instructions.

Source discovery skips symlinks, `.env`-prefixed paths, common generated directories, and nested `.gitignore` matches. Workspace discovery skips linked directories and rejects symlinked manifest and pnpm workspace files. Compiler/config reads use real-path containment checks under the chosen root and reject `.env`-prefixed paths; graph file queries also check workspace-relative containment. The JSON configuration is data-only, size-limited, and rejects symlinks. Traversals have depth and node limits.

Source discovery and compiler reads use a 2 MiB per-input limit. Source discovery stops after 100,000 directory entries and skips directories beyond depth 64; skipped inputs and incomplete discovery produce diagnostics. The CLI returns exit code 2 for diagnostics marked `category: "incomplete"` while still printing the report, and `init` aborts. Workspace manifest and configuration reads have the same input cap, and workspace traversal fails explicitly if it exceeds 100,000 entries or depth 64.

These protections are a preview, not a security audit or an atomic filesystem sandbox. Filesystem changes during analysis can race path checks; workspace discovery and source discovery do not have identical ignore behavior, and global Git excludes and `.git/info/exclude` are not applied. Arbitrary source files may still contain sensitive data. Cross-platform behavior and adversarial repositories require further testing. Executable configuration and custom plugins are not supported.

Please report vulnerabilities privately to the maintainers rather than publishing exploit details before they can respond.
