# Rendered design previews

All **13** SVG previews are self-contained, XML-strict, white-background vector graphics generated reproducibly via `pnpm diagrams:build` and verified via `pnpm diagrams:validate` (including SQL migration parity and sub-row FK/PK connector geometry checks; see [erd-connectors.md](../erd-connectors.md) and [`manifest.json`](manifest.json)).

| Category     | Preview                                                                  | Editable source                                               |
| ------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Use Cases    | [01a iBanking System use cases (UML 2.5)](01a-ibanking-use-case.svg)     | [PlantUML](../01a-ibanking-use-case.puml)                     |
| Use Cases    | [01b University System use cases (UML 2.5)](01b-university-use-case.svg) | [PlantUML](../01b-university-use-case.puml)                   |
| ERDs         | [02 Banking logical ERD](02-banking-erd.svg)                             | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| ERDs         | [02 Tuition Management logical ERD](02-university-erd.svg)               | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| ERDs         | [02 Student Management logical ERD](02-student-erd.svg)                  | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| ERDs         | [02 Cross-context logical references](02-cross-context-erd.svg)          | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| ERDs         | [02 Physical database schema appendix (30 tables)](02-physical-erd.svg)  | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| ERDs         | [02 MongoDB CQRS document model](02-mongodb-read-model.svg)              | [MongoDB Model](../02-mongodb-model.json)                     |
| Architecture | [03 System architecture](03-architecture.svg)                            | [PlantUML](../03-architecture.puml)                           |
| State        | [05 Payment and hold states](05-payment-state.svg)                       | [Mermaid](../05-payment-state.mmd)                            |
| State        | [10 Tuition states](10-university-state.svg)                             | [Mermaid](../10-university-state.mmd)                         |
| Sequence     | [06 End-to-end sequence](06-payment-sequence.svg)                        | [Mermaid](../06-payment-sequence.mmd)                         |
| Sequence     | [15 Failure & recovery sequence](15-failure-sequence.svg)                | [Mermaid](../15-failure-sequence.mmd)                         |
