# Configuration

ArchWeave uses a data-only JSON configuration file (`archweave.config.json`) at the workspace root. No JavaScript or TypeScript configuration code is executed.

## Security and validation bounds

- Must be a regular, non-symlinked file inside the canonical workspace root (`64 KiB` maximum).
- Rejects unknown configuration keys, unknown rule IDs, invalid severities, invalid option schemas, out-of-range integers, invalid or unsupported RE2 naming regexes, and baseline paths that escape the workspace or target `.env*`.

Naming regexes use [RE2 syntax](https://github.com/google/re2/wiki/Syntax), not all JavaScript `RegExp` syntax. Lookahead, lookbehind, and backreferences are unsupported and produce an explicit configuration error. Matching searches for a substring unless the pattern is anchored. Existing JavaScript patterns should be reviewed when migrating; syntax and edge-case semantics can differ.

## Supported fields

```json
{
  "schemaVersion": 1,
  "include": ["src/**"],
  "exclude": ["fixtures/**"],
  "baseline": ".archweave/baseline.json",
  "architecture": {
    "preset": "feature-based",
    "modules": {
      "app": "src/app/**",
      "features": "src/features/**",
      "shared": "src/shared/**"
    },
    "boundaries": [
      {
        "from": "shared",
        "disallow": ["features", "app"]
      }
    ]
  },
  "rules": {
    "no-circular-dependencies": "error",
    "no-cross-feature-imports": "error",
    "enforce-public-api": "error",
    "no-deep-imports": "warn"
  },
  "packages": {
    "packages/core": {
      "rules": {
        "max-file-dependencies": ["warn", { "max": 20 }]
      }
    }
  },
  "overrides": [
    {
      "files": ["**/*.test.ts"],
      "rules": {
        "max-file-dependencies": "off"
      }
    }
  ]
}
```

### Presets

`type-based`, `feature-based`, `domain-based`, `feature-sliced-design`, `atomic-design`, `layered`, `clean`, `hexagonal`, and `custom`.

### Rule value formats

- `"error"` / `"warn"` / `"info"` / `"off"`
- `["warn", { "maxExternalDepth": 1 }]`
- `{ "severity": "error", "options": { "ignoreTypeOnly": true } }`

## Precedence

Configuration merges deterministically from lowest to highest precedence:

1. **Preset defaults** (only when `architecture.preset` is explicitly specified)
2. **Workspace `architecture` and `rules`**
3. **Package-level `packages[selector]`** (matched by package path, name, or glob; exact matches outrank globs)
4. **Ordered `overrides`** (`files` / `exclude` globs evaluated in array order)
5. **CLI flags** (e.g. `--preset`, `--baseline`, `--config`)
