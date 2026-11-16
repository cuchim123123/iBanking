# Diagram deliverables and review gates

The [diagram inventory](diagrams/README.md) maps the full design review scope to editable sources, auto-generated connector tables ([`erd-connectors.md`](diagrams/erd-connectors.md)), and the **13** rendered SVG previews in [`docs/diagrams/previews/`](diagrams/previews/README.md) (**Use Cases**, **ERDs**, **Architecture**, **State**, and **Sequence**).

Run `pnpm diagrams:build` after modifying any `.puml`, `.dbml`, `.json`, or `.mmd` source, then run `pnpm diagrams:validate` to verify PostgreSQL migration parity, MongoDB model parity, exact FK/PK column-port SVG geometry, XML well-formedness, and manifest freshness.
