# Architecture diagram set

Authoritative diagram set focused strictly on **Use Cases**, **ERDs**, **Architecture**, **State**, and **Sequence** diagrams across the separated `iBanking System` and external `University System`:

## Reproducible generation and verification

Every rendered `.svg` preview under [`previews/`](previews/README.md) is generated reproducibly from the editable sources using pinned local tooling (`node`, Graphviz `dot`, Java + PlantUML `1.2026.10`, `@dbml/core`, `libpg-query`, and `mermaid@11.17.2`):

```powershell
pnpm diagrams:build     # Regenerate all 13 SVG previews, manifest.json & erd-connectors.md
pnpm diagrams:validate  # Cross-check DBML == SQL migrations, Mongo model == TS code, SVG ports & XML
```

- **Exact FK/PK Port Routing**: Graphviz HTML-table row ports (`<column>_w` and `<column>_e`) attach every relationship arrow to its exact FK/referenced-PK column row and are geometrically checked by [`tools/diagrams/lib/erd/verify-svg.mjs`](../../tools/diagrams/lib/erd/verify-svg.mjs).
- **Verified Connector Table**: See [erd-connectors.md](erd-connectors.md) for the auto-generated audit of every physical `FOREIGN KEY` vs application-only logical reference.

## Inventory and coverage

| Category     | Editable sources                                                                                          | Rendered previews & scope                                                                                                                                                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use Cases    | [01a iBanking](01a-ibanking-use-case.puml), [01b University](01b-university-use-case.puml)                | Two independent UML 2.5 Use Case diagrams for `iBanking System` and `University System` (`Tuition Management` & `Student Management`).                                                                                                                                                                  |
| ERDs         | [02 Canonical DBML](02-erd.dbml) + [ERD views](erd-views.json), [02 MongoDB Model](02-mongodb-model.json) | [Banking](previews/02-banking-erd.svg), [Tuition](previews/02-university-erd.svg), [Student](previews/02-student-erd.svg), [Cross-context](previews/02-cross-context-erd.svg), [Physical Appendix (46 tables)](previews/02-physical-erd.svg), [MongoDB Read Model](previews/02-mongodb-read-model.svg). |
| Architecture | [03 System architecture](03-architecture.puml)                                                            | Orthogonal component/data-store architecture across Client Edge, `iBanking System` (`Banking DB`, Debezium, Kafka, Workers, Projector, `MongoDB`), and external `University System` (`Tuition API`/`Tuition DB` + `Student API`/`Student DB` synced via REST).                                          |
| State        | [05 Banking states](05-payment-state.mmd), [10 Tuition states](10-university-state.mmd)                   | Payment / FundsHold lifecycles and Tuition `confirmation_operations` state machines.                                                                                                                                                                                                                    |
| Sequence     | [06 End-to-end payment](06-payment-sequence.mmd), [15 Failure & recovery](15-failure-sequence.mmd)        | End-to-end customer payment / SSE / REST-webhook / CQRS sequence and critical-failure recovery flows.                                                                                                                                                                                                   |

## Consistency review

- [`02-erd.dbml`](02-erd.dbml) models 46 tables across the Banking service databases, Tuition and Student. Validation checks the migration files for table, column, key and relationship parity.
- [`02-mongodb-model.json`](02-mongodb-model.json) models seven collections. Validation compares collection names and checks the documented field and index names against [`mongo-read.service.ts`](../../apps/history-projection-service/src/projection/infrastructure/persistence/mongo-read.service.ts).
- All **13** active diagrams are checked for SVG XML well-formedness, manifest hash freshness, and PlantUML use-case hygiene (`pnpm diagrams:validate`).
