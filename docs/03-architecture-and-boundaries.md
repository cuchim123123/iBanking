# Architecture and boundaries

[ADR-0006](adr/0006-hold-first-async-university-settlement.md) defines two independently deployable systems and a hold-first workflow. The [architecture diagram](diagrams/03-architecture.mmd) shows their APIs and databases.

| System | Authority |
|---|---|
| Banking | Customer authentication and profile, posted and available balance, holds, OTP, journal, posted history and durable workflow |
| University Tuition | MSSV, canonical invoice identity and amount/version, eligibility, PAID and durable confirmation or closure results |

Banking submits and queries over HTTPS. University uses authenticated callbacks. Each system commits local state and its work intent together. Banking emails receipts after capture. Kafka is internal to Banking when production evidence supports adoption. Keep repository/DAO separation and typed injected configuration. See the [settlement sequence](diagrams/06-payment-sequence.mmd).
