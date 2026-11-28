# Configuration

Configuration is intended to control discovery, exclusions, architecture policies, and workspace behavior. The project should provide safe defaults, validate external inputs, and report actionable errors. Executable configuration and plugins carry code-execution risk; their trust model must be documented before they are supported. Never assume heuristic framework detection changes project files or architecture rules automatically.

Consult [implementation status](../IMPLEMENTATION_STATUS.md) and actual CLI help for currently supported formats and options. Examples should be added only after they can be verified.
