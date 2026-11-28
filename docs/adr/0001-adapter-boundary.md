# ADR 0001: Composable framework adapters

Status: accepted as a design direction.

## Context

Projects and monorepos may combine languages and frameworks. For example, Next.js projects also use React and JavaScript or TypeScript; Nuxt projects also use Vue. Detection alone does not supply framework-specific architectural understanding.

## Decision

Define a framework-independent core and an extensible adapter contract from the foundation phase. Discover and select applicable adapters independently per workspace package, and allow their contributions to compose. The core owns shared graph construction, configuration, diagnostics, and analysis; adapters contribute framework facts and rules. Represent cross-application runtime relationships only with explicit configuration or reliable static evidence.

## Consequences

Adapter combinations need realistic integration fixtures, deterministic merging, and clear conflict semantics. Stable v1.0.0 requires dedicated operational support for every framework named in the roadmap. This decision does not imply all adapters or a public third-party plugin API are already implemented.
