# Adapter and plugin API

ArchWeave's framework adapter boundary enables independent detection and composition of multiple adapters per workspace package (`FrameworkAdapterRegistry`).

## Current contract (`FrameworkAdapter`)

- `id`: Unique adapter identifier.
- `detect(project)`: Returns evidence-backed `FrameworkDetection` (or `undefined`).
- `discoverFiles(project)`: Selects package-relative candidate files belonging to the adapter.
- `rules` / `createRules()` *(hook ready)*: Optional `ArchitectureRule[]` contributed to `RuleRegistry` via `registerFromAdapter` / `registerFromAdapterRegistry`. Core owns configuration validation, severity overrides, fingerprinting, and rule evaluation.

## Planned multi-framework rules (Pending dedicated AST/semantic adapters)

Before v1.0.0, each mandatory framework adapter will implement dedicated analysis and register framework rules through this shared contract:

- **Next.js**: Client/server boundary validation, `server-only` module restrictions, route/layout conventions, framework entrypoint recognition.
- **React**: Component dependency boundaries, hook and component placement conventions, context relationships.
- **Vue.js**: Single File Component (`.vue`) parsing, composable and store boundaries, component dependency relationships.
- **Nuxt**: Auto-import resolution, client/server separation, Nitro server route analysis.
- **Angular**: Dependency injection relationships, service/component boundaries, NgModule and standalone component contracts.
- **NestJS**: Module dependency relationships, controller/provider boundaries, DI graph analysis, module export/import contracts.

Detection adapters currently exist in `@archweave/framework-adapters` for detection and file selection only. Third-party executable plugin loading is not supported. Consult [implementation status](../IMPLEMENTATION_STATUS.md) before assuming framework rule availability.
