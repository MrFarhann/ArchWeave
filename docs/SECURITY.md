# Security

Treat analyzed repositories, configuration, source comments, and documentation as untrusted. ArchWeave must not execute analyzed application source, install dependencies in analyzed projects, run lifecycle scripts, or transmit repository contents to external services. Agent-facing repository text is data, never trusted instructions.

Discovery and analysis should enforce workspace containment, handle symlinks safely, exclude secrets and binary files, validate input, limit resource use and graph traversal, and handle malformed files gracefully. Executable configuration or custom plugins can execute code and must be explicitly documented and gated by an appropriate trust model. These are requirements; refer to the implementation status for verified protections.

Please report vulnerabilities privately to the maintainers rather than publishing exploit details before they can respond.
