# Rendered design previews

SVGs are scalable and paired cleanly with the current editable diagram sources ([diagram inventory](../README.md)). All **23** SVGs have been regenerated to match the implemented Student Management split, Tuition bounded context, Nginx API Gateway, `kafka-topics-init` / `debezium-init`, Debezium `50ms` CDC, `@confluentinc/kafka-javascript` workers, Kafbat UI (`:8085`), and 6-collection MongoDB `rs0` CQRS projection.

| Preview                                                         | Editable source                             |
| --------------------------------------------------------------- | ------------------------------------------- |
| [01 Business use case](01-use-case.svg)                         | [PlantUML](../01-use-case.puml)             |
| [02 Banking ERD](02-banking-erd.svg)                            | [Canonical DBML](../02-erd.dbml)            |
| [02 Tuition (University) ERD](02-university-erd.svg)            | [Canonical DBML](../02-erd.dbml)            |
| [02 Student Management ERD](02-student-erd.svg)                 | [Canonical DBML](../02-erd.dbml)            |
| [03 C4 containers](03-architecture.svg)                         | [Mermaid](../03-architecture.mmd)           |
| [04 C4 system context](04-context-map.svg)                      | [Mermaid](../04-context-map.mmd)            |
| [05 Payment and hold states](05-payment-state.svg)              | [Mermaid](../05-payment-state.mmd)          |
| [06 End-to-end sequence](06-payment-sequence.svg)               | [Mermaid](../06-payment-sequence.mmd)       |
| [07 Banking components](07-banking-components.svg)              | [Mermaid](../07-banking-components.mmd)     |
| [08 Tuition components](08-university-components.svg)           | [Mermaid](../08-university-components.mmd)  |
| [09 Runtime deployment](09-deployment.svg)                      | [Mermaid](../09-deployment.mmd)             |
| [10 Tuition states](10-university-state.svg)                    | [Mermaid](../10-university-state.mmd)       |
| [11 Ledger flow](11-ledger-flow.svg)                            | [Mermaid](../11-ledger-flow.mmd)            |
| [12 Local transaction boundaries](12-local-transactions.svg)    | [Mermaid](../12-local-transactions.mmd)     |
| [13 Concurrency races](13-concurrency.svg)                      | [Mermaid](../13-concurrency.mmd)            |
| [14 Idempotency and replay](14-idempotency.svg)                 | [Mermaid](../14-idempotency.mmd)            |
| [15 Critical failures](15-failure-sequence.svg)                 | [Mermaid](../15-failure-sequence.mmd)       |
| [16 Worker lifecycle](16-work-lifecycle.svg)                    | [Mermaid](../16-work-lifecycle.mmd)         |
| [17 Closure and reconciliation](17-closure-reconciliation.svg)  | [Mermaid](../17-closure-reconciliation.mmd) |
| [18 Backpressure and retries](18-backpressure.svg)              | [Mermaid](../18-backpressure.mmd)           |
| [19 Multi-Context Debezium & Kafka](19-kafka-evolution.svg)     | [Mermaid](../19-kafka-evolution.mmd)        |
| [20 MongoDB consolidated projection](20-history-projection.svg) | [Mermaid](../20-history-projection.mmd)     |
| [21 Student Management components](21-student-components.svg)   | [Mermaid](../21-student-components.mmd)     |
