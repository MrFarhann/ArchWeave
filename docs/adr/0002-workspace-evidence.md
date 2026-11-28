# ADR 0002: Workspace relationships require explicit evidence

## Status

Accepted for the initial preview; resolution and graph coverage remain incomplete.

## Context

A monorepo may contain unrelated applications and packages with similar names. A manifest dependency name alone does not prove which installed package is used, and a source import does not prove an HTTP or other runtime relationship between applications. Guessing makes architectural findings misleading.

## Decision

Discover packages independently and retain manifest dependency evidence. Record name-only matches as unresolved candidates. For source imports, use explicit workspace or local-path declarations and supported package exports, conditions, and subpaths to map to already discovered source files. Retain the evidence on resolved source edges. Report unsupported, ambiguous, blocked, or missing targets as unresolved. Keep declared package relationships distinct from source-import relationships in the graph. Never invent cross-application runtime relationships without explicit configuration or reliable static evidence.

Restrict compiler/config reads and file queries to the selected workspace, skip linked source entries, and treat repository data as untrusted. This is a containment policy with known implementation limits, not a security boundary against concurrent filesystem manipulation.

## Consequences

Analysis works without installing an analyzed project's dependencies, but produces incomplete results where evidence or supported resolution is unavailable. Export arrays, workspace aliases, package-manager version-range validation, and some TypeScript resolution modes require further work. Explicit declarations reflect project intent and do not prove installed state. Symbol references and static impact remain partial. Future changes must retain these distinctions and add realistic fixtures and integration tests.
