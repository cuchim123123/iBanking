# Diagram deliverables and review gates

The [diagram inventory](diagrams/README.md) maps the full design review scope to editable sources, auto-generated connector tables ([`erd-connectors.md`](diagrams/erd-connectors.md)), and the **26** rendered SVG previews in [`docs/diagrams/previews/`](diagrams/previews/README.md). Business Use Case, Logical ERDs, Cross-Context/MongoDB Read Model, and System/Container Architecture are primary design deliverables; the Physical Database Schema Appendix and operational views document detailed persistence, financial invariants, and failure recovery.

Run `pnpm diagrams:build` after modifying any `.puml`, `.dbml`, `.json`, or `.mmd` source, then run `pnpm diagrams:validate` to verify PostgreSQL migration parity, MongoDB model parity, exact FK/PK column-port SVG geometry, XML well-formedness, and manifest freshness.
