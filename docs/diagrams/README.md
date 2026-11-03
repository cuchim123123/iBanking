# Editable design diagrams

| Source | Review focus |
|---|---|
| [Use case](01-use-case.puml) | Login, account, tuition lookup, full payment, OTP and receipt |
| [ERD](02-erd.dbml) | Service ownership, foreign keys and financial constraints |
| [Architecture](03-architecture.mmd) | Deployable services, stores and network calls |
| [Context map](04-context-map.mmd) | Authority and integration contracts |
| [Payment and OTP state](05-payment-state.mmd) | Success, rejection, expiry and challenge lifecycle |
| [Payment sequence](06-payment-sequence.mmd) | Local commits, confirmation inquiry and reversal |

The DBML notes describe PostgreSQL CHECK constraints and partial unique indexes to implement in migrations. Treat these as design sources and update them alongside implementation. See the [OpenAPI contract](../openapi.yaml) and [settlement details](../07-data-and-concurrency.md).
