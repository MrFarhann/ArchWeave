# `@archweave/core`

Framework-independent static/semantic JavaScript and TypeScript analyzer, deterministic `DirectedGraph`, architecture preset & rule engine, baseline manager, persistent analysis cache (`recompute-semantic-and-architecture`), offline HTML graph renderer, Git change validator, and deterministic context retrieval engine.

`@archweave/core` stays strictly independent of CLI (`commander`) and language/framework adapters.

> **Preview Status (`0.1.0`)**: JavaScript and TypeScript analysis is active; React, Next.js, Vue.js, Nuxt, NestJS, and Angular currently provide **detection only** before `v1.0.0`. ArchWeave never executes analyzed code or installs target dependencies.

---

## Requirements

- **Node.js** `>= 22`

## Installation

```bash
npm install @archweave/core @archweave/language-adapters @archweave/framework-adapters
```

## Example Usage

```ts
import {
  AnalysisSession,
  buildContext,
  checkWorkspace,
  createDefaultRuleRegistry,
  renderGraphHtml,
  writeGraphHtml,
} from '@archweave/core';
import { createDefaultAdapterRegistry } from '@archweave/language-adapters';
import { registerFrameworkDetectionAdapters } from '@archweave/framework-adapters';

const adapterRegistry = createDefaultAdapterRegistry();
registerFrameworkDetectionAdapters(adapterRegistry);
const ruleRegistry = createDefaultRuleRegistry(adapterRegistry);

// One-shot workspace analysis, graph construction, and rule evaluation
const report = await checkWorkspace('/path/to/workspace', {
  adapterRegistry,
  ruleRegistry,
});

// Task-oriented deterministic context retrieval (without reading source text into bundles)
const context = buildContext(
  report,
  {
    root: report.analysis.root,
    query: 'refactor payment service',
    profile: 'standard',
  },
  { ruleRegistry },
);

// Generate a self-contained offline HTML dependency graph viewer
const html = renderGraphHtml(report, { ruleRegistry });
await writeGraphHtml(report.analysis.root, report, '.archweave/graph.html', {
  ruleRegistry,
});

// Or use AnalysisSession for freshness-verified reuse & persistent cache telemetry
const session = new AnalysisSession(
  '/path/to/workspace',
  { adapterRegistry, ruleRegistry },
  { registriesAreStable: true },
);
const snapshot = await session.getSnapshot();
```

## Documentation

- [Architecture Overview](https://github.com/MrFarhann/ArchWeave/blob/main/docs/ARCHITECTURE.md)
- [Rule Engine](https://github.com/MrFarhann/ArchWeave/blob/main/docs/RULE_ENGINE.md)
- [Graph Schema](https://github.com/MrFarhann/ArchWeave/blob/main/docs/GRAPH_SCHEMA.md)
- [Context Retrieval](https://github.com/MrFarhann/ArchWeave/blob/main/docs/CONTEXT.md)
- [Security & Trust Model](https://github.com/MrFarhann/ArchWeave/blob/main/docs/SECURITY.md)

MIT License — Copyright (c) 2026 Farhan
