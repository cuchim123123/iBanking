# Rendered design previews

All **26** SVG previews are self-contained, XML-strict, white-background vector graphics generated reproducibly via `pnpm diagrams:build` and verified via `pnpm diagrams:validate` (including SQL migration parity and sub-row FK/PK connector geometry checks; see [erd-connectors.md](../erd-connectors.md) and [`manifest.json`](manifest.json)).

| Preview                                                                 | Editable source                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| [01 Business use case (UML 2.5)](01-use-case.svg)                       | [PlantUML](../01-use-case.puml)                               |
| [02 Banking logical ERD](02-banking-erd.svg)                            | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| [02 Tuition Management logical ERD](02-university-erd.svg)              | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| [02 Student Management logical ERD](02-student-erd.svg)                 | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| [02 Cross-context logical references](02-cross-context-erd.svg)         | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| [02 Physical database schema appendix (30 tables)](02-physical-erd.svg) | [Canonical DBML](../02-erd.dbml) + [Views](../erd-views.json) |
| [02 MongoDB CQRS document model](02-mongodb-read-model.svg)             | [MongoDB Model](../02-mongodb-model.json)                     |
| [03 C4 containers](03-architecture.svg)                                 | [PlantUML](../03-architecture.puml)                           |
| [04 C4 system context](04-context-map.svg)                              | [Mermaid](../04-context-map.mmd)                              |
| [05 Payment and hold states](05-payment-state.svg)                      | [Mermaid](../05-payment-state.mmd)                            |
| [06 End-to-end sequence](06-payment-sequence.svg)                       | [Mermaid](../06-payment-sequence.mmd)                         |
| [07 Banking components](07-banking-components.svg)                      | [Mermaid](../07-banking-components.mmd)                       |
| [08 Tuition components](08-university-components.svg)                   | [Mermaid](../08-university-components.mmd)                    |
| [09 Runtime deployment](09-deployment.svg)                              | [Mermaid](../09-deployment.mmd)                               |
| [10 Tuition states](10-university-state.svg)                            | [Mermaid](../10-university-state.mmd)                         |
| [11 Ledger flow](11-ledger-flow.svg)                                    | [Mermaid](../11-ledger-flow.mmd)                              |
| [12 Local transaction boundaries](12-local-transactions.svg)            | [Mermaid](../12-local-transactions.mmd)                       |
| [13 Concurrency races](13-concurrency.svg)                              | [Mermaid](../13-concurrency.mmd)                              |
| [14 Idempotency and replay](14-idempotency.svg)                         | [Mermaid](../14-idempotency.mmd)                              |
| [15 Critical failures](15-failure-sequence.svg)                         | [Mermaid](../15-failure-sequence.mmd)                         |
| [16 Worker lifecycle](16-work-lifecycle.svg)                            | [Mermaid](../16-work-lifecycle.mmd)                           |
| [17 Closure and reconciliation](17-closure-reconciliation.svg)          | [Mermaid](../17-closure-reconciliation.mmd)                   |
| [18 Backpressure and retries](18-backpressure.svg)                      | [Mermaid](../18-backpressure.mmd)                             |
| [19 Multi-Context Debezium & Kafka](19-kafka-evolution.svg)             | [Mermaid](../19-kafka-evolution.mmd)                          |
| [20 MongoDB consolidated projection](20-history-projection.svg)         | [Mermaid](../20-history-projection.mmd)                       |
| [21 Student Management components](21-student-components.svg)           | [Mermaid](../21-student-components.mmd)                       |
