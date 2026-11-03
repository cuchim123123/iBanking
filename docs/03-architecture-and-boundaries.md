# Architecture and boundaries

[ADR-0005](adr/0005-external-banking-tuition-settlement.md) defines two independently deployable systems. The [architecture diagram](diagrams/03-architecture.mmd) shows their APIs and databases.

| System | Authority |
|---|---|
| Banking | Customer profile and authentication, accounts, balances, OTP, payment workflow, journal, transaction history, idempotency and outbox |
| University Tuition | MSSV, student names, canonical invoice identity and amount/version, eligibility, PAID and confirmation outcomes |

The web client uses Banking. Banking calls University directly over authenticated HTTP and uses a mail adapter for OTP and receipts. Banking owns its workflow workers. Each system owns its own database and uses command repositories and query DAOs. Remote calls run outside local database transactions. University acceptance and Banking completion are separate local commits. See the [settlement sequence](diagrams/06-payment-sequence.mmd).
