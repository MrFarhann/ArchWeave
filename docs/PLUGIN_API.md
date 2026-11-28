# Adapter and plugin API

ArchWeave's intended framework adapter boundary permits independent detection and selection of multiple adapters per package. Adapters can contribute discovered files, parsed facts, semantic relationships, entry points, diagnostics, framework rules, and context enrichment. The framework-independent core owns graph construction, configuration, common diagnostics, and analysis services.

This is a design direction; consult implementation and tests for the actual contract and stability. Third-party plugin loading and executable plugin trust are separate concerns and must not be assumed to be available.
