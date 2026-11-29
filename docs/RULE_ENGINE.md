# Rule engine

The architecture rule engine evaluates explicit workspace, package, and path-scoped policies against analyzed files, edges, symbols, workspace manifests, and the directed dependency graph.

## Built-in rules

| Rule ID | Category | Default | Description |
| --- | --- | --- | --- |
| `no-circular-dependencies` | `dependencies` | `error` | Disallows file or package dependency cycles (`ignoreTypeOnly`, `scope`: `file \| package \| both`). |
| `no-forbidden-imports` | `boundaries` | `error` | Enforces `architecture.boundaries` across modules, layers, and workspace packages (imports and manifests). |
| `no-cross-feature-imports` | `boundaries` | `error` | Prevents direct imports across feature slices (`allow`, `ignoreTypeOnly`, `allowPublicApi`). |
| `no-cross-domain-imports` | `boundaries` | `error` | Prevents direct imports across domain slices (`allow`, `ignoreTypeOnly`, `allowPublicApi`). |
| `no-layer-violations` | `boundaries` | `error` | Enforces ordered or explicit layer dependency directions (`allowSameLayer`, `ignoreTypeOnly`). |
| `enforce-public-api` | `boundaries` | `error` | Requires cross-package and cross-module/slice imports to enter through declared public APIs or package `exports`. |
| `no-deep-imports` | `boundaries` | `warn` | Flags deep external subpaths, cross-boundary internal subpaths, or deep `../` traversals. |
| `no-unresolved-imports` | `dependencies` | `error` | Reports unresolved import/require/re-export specifiers (`ignorePatterns`, `ignoreTypeOnly`). |
| `file-naming-convention` | `naming` | `warn` | Enforces `kebab-case`, `camelCase`, `PascalCase`, `snake_case`, `SCREAMING_SNAKE_CASE`, prefixes, suffixes, or regexes on files. |
| `directory-naming-convention` | `naming` | `warn` | Enforces naming conventions on discovered source directories. |
| `max-module-dependencies` | `complexity` | `warn` | Limits outgoing dependency fan-out per architectural module or package (`max`, `ignoreTypeOnly`, `includeExternal`). |
| `max-file-dependencies` | `complexity` | `warn` | Limits outgoing dependency fan-out per file. |
| `restricted-external-dependencies` | `boundaries` | `error` | Enforces `disallow` and `allowOnly` restrictions on external packages and optional package manifests (`checkManifests`). |

Use `archweave rules list` and `archweave rules explain <ruleId>` for option schemas and examples.

## Severities, fingerprints, and extensibility

Naming-rule regular expressions use RE2JS boolean substring matching, with a 512-character pattern limit. Use anchors when a whole name must match. RE2 syntax excludes JavaScript lookahead, lookbehind, and backreferences; unsupported patterns fail during configuration validation instead of falling back to JavaScript. Some edge-case semantics differ from JavaScript `RegExp`; review existing patterns during migration. See the [RE2 syntax reference](https://github.com/google/re2/wiki/Syntax) and [RE2JS documentation](https://github.com/le0pard/re2js).

- **Severities**: `off`, `info`, `warn`, `error`. Only `error` causes `check` exit code `1`.
- **Stable fingerprints**: SHA-256 over canonical `(ruleId, file, target, specifier, edgeKind, fingerprintKey, occurrence)`. Moving lines or adding comments above an offending import does not alter its fingerprint.
- **Baselines**: `.archweave/baseline.json` records suppressed fingerprints (`existing`), flags newly introduced violations (`new`), and reports `resolved`, `stale`, and configuration compatibility (`configDigest`).
- **Custom & adapter rules**: `RuleRegistry` accepts custom `ArchitectureRule` implementations and framework adapter rules via `FrameworkAdapter.rules` or `createRules()`. Future dedicated framework rules (React, Next.js, Vue, Nuxt, Angular, NestJS) will plug into this shared contract.

## Limitations

- Unresolved imports are never fabricated into guessed target edges; inferred preset observations are never enforced without explicit user configuration.
- Automatic source code fixes are intentionally omitted to avoid unsafe AST/module rewrites.
