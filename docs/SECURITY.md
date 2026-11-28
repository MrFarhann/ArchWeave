# Security

Treat analyzed repositories, configuration files, baselines, source comments, and documentation as untrusted data. ArchWeave analyzes locally and never executes analyzed source, installs analyzed dependencies, runs lifecycle scripts, or calls external AI services.

## Containment and resource bounds

- **Path canonicalization**: Roots, configurations, baselines, and file queries canonicalize paths via `realpathSync.native` and reject workspace escapes (`..` or absolute targets outside root).
- **Symlink & sensitive-file exclusions**: Source discovery skips symlinks and `.env*` entries; workspace discovery skips linked directories and rejects symlinked manifests; config/baseline readers/writers check `lstat` on targets and ancestor directories to refuse symlinks and `.env*` paths.
- **Data-only configuration & baselines**: `archweave.config.json` (`64 KiB` limit) and `.archweave/baseline.json` (`4 MiB` limit) accept strictly validated JSON schemas; no executable config or dynamic third-party plugin code is loaded.
- **Discovery & compiler bounds**: `2 MiB` per input file, `100,000` directory entries, depth `64`. Incomplete inputs emit `category: "incomplete"` diagnostics and cause CLI exit code `2`; `init` and `baseline create` abort rather than writing partial files.
- **Regex length bound**: User-supplied naming convention regexes are validated at config load time and capped at `512` characters.

These bounds provide defensive preview containment rather than an OS-level atomic filesystem sandbox against concurrent modifications. Report vulnerabilities privately to the maintainers.
