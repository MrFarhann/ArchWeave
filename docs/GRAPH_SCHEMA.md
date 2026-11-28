# Graph schema

The target graph is directed and versioned, with deterministic identifiers and explicit node and edge kinds. It should represent workspace packages and source files, and where supported symbols and external dependencies. Relationships should record origin and resolution status, distinguishing runtime from type-only dependencies. Unresolved references must be diagnostics rather than invented graph edges.

Traversals must be bounded and cycle-safe. Cross-package dependencies require evidence from source or configuration; cross-application runtime edges require explicit configuration or reliable static evidence. The precise serialization format is subject to the implemented API and versioned schema.
