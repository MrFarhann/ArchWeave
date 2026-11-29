# Security

Treat analyzed repositories, configuration files, baselines, source comments, and documentation as untrusted data. ArchWeave analyzes locally and never executes analyzed source, installs analyzed dependencies, runs lifecycle scripts, or calls external AI services.

## Containment and resource bounds

- **Path canonicalization**: Roots, configurations, baselines, and file queries canonicalize paths via `realpathSync.native` and reject workspace escapes (`..` or absolute targets outside root).
- **Symlink & sensitive-file exclusions**: Source discovery skips symlinks and `.env*` entries; workspace discovery skips linked directories and rejects symlinked manifests; config/baseline readers/writers check `lstat` on targets and ancestor directories to refuse symlinks and `.env*` paths.
- **Data-only configuration & baselines**: `archweave.config.json` (`64 KiB` limit) and `.archweave/baseline.json` (`4 MiB` limit) accept strictly validated JSON schemas; no executable config or dynamic third-party plugin code is loaded.
- **Discovery & compiler bounds**: `2 MiB` per input file, `100,000` directory entries, depth `64`. Incomplete inputs emit `category: "incomplete"` diagnostics and cause CLI exit code `2`; `init` and `baseline create` abort rather than writing partial files.
- **Naming regexes**: User-supplied naming patterns are capped at `512` characters, compiled with RE2JS, and matched with its linear-time boolean search rather than JavaScript's backtracking `RegExp`. Unsupported constructs fail configuration validation; see [rule engine](RULE_ENGINE.md). This protects that matching path, not all possible resource exhaustion or every third-party dependency. RE2JS lookbehind is disabled; the pinned version is newer than the fix for [GHSA-gg6h-894w-4m9c](https://github.com/le0pard/re2js/security/advisories/GHSA-gg6h-894w-4m9c).
- **Agent guidance**: Managed sections preserve user-authored content, reject malformed markers and unmanaged existing skills, refuse symlinked output paths, and check targets again before writing. The two-file sync is not transactional. Generated guidance uses fixed instructions and validated identifiers; it does not promote repository comments or custom messages to instructions.
- **MCP and Git**: MCP serves bounded read-only requests in a selected workspace, reports cached snapshots as unverified, and requires explicit refresh for a new scan. Git is invoked with argument arrays rather than a shell; sensitive change paths are redacted and Git failures are sanitized. These protections do not guarantee removal of every possible secret from repository data.

These bounds provide defensive preview containment rather than an OS-level atomic filesystem sandbox against concurrent modifications. Report vulnerabilities privately to the maintainers.
