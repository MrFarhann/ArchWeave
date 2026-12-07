# `@archweave/framework-adapters`

This package currently detects React, Next.js, Vue.js, Nuxt, NestJS, and Angular from package manifest dependency declarations and reports candidate source files. Detection is performed independently for each package using facts supplied by the caller. The reported version is the declared constraint, not a verified installed version. Missing declarations are not proof that a framework is absent.

These adapters are **detection-only**. They do not yet implement framework-specific AST analysis, relationships, entry points, rules, context retrieval, or impact analysis and must not be described as complete framework support. The registry supports composing these with language adapters and future framework-specific analysis.

## Installation

```bash
npm install @archweave/framework-adapters @archweave/core
```

See [ArchWeave](https://github.com/MrFarhann/ArchWeave#readme) for full documentation.
