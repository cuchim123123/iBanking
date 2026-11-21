# ADR-0009 — Microservices Decomposition, Database-per-Service Isolation, and In-Process Distributed Saga Orchestration

**Status:** Accepted Architecture Decision (Implementation Complete).  
**Scope:** Autonomous decomposition of the iBanking Platform from a modular monolith into 7 independently deployable microservices with isolated database schemas, gRPC synchronous communication, Kafka asynchronous outbox CDC, and a crash-safe distributed hold-first settlement saga.  
**Preserved External Boundaries:** University Tuition (`apps/tuition`) and Student Management (`apps/student-management`) remain 100% functionally unchanged. External University REST APIs and signed webhooks are strictly preserved.

---

## 1. Context and Problem Statement

Under the previous baseline ([ADR-0001](0001-financial-consistency-boundary.md) through [ADR-0008](0008-student-context-and-mongodb-read-projection.md)), all Banking capabilities shared a single PostgreSQL database (`banking-db`), a shared transactional outbox table (`outbox_events`), and cross-cutting ACID transactions spanning customer accounts, payments, OTP verification, fund holds, and double-entry journals.

While modular internally, the monolith presented critical scalability and resilience risks:

1. **Shared Database & Blast Radius**: High query load or locks on customer accounts could stall payment processing and OTP verification.
2. **Cross-Network Transactions Anti-Pattern**: Attempting naive service extraction by holding local database locks across network RPCs causes connection pool exhaustion, cascading lock blocking, and indeterminate distributed state on timeouts.
3. **Monolithic Outbox Coupling**: A single outbox table multiplexed disparate domain events and worker queues across payments, emails, and projections.

---

## 2. Decision Summary & Decomposed Service Matrix

The Banking platform is decomposed into **7 autonomous microservices**, each with dedicated database ownership, independent migrations, type-safe gRPC contracts, and isolated transaction boundaries:

| Microservice                     | Application Path                  | Logical Database    | Primary Protocols            | Responsibilities & Invariant Ownership                                                                                      |
| :------------------------------- | :-------------------------------- | :------------------ | :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| **`account-service`**            | `apps/account-service`            | `account_db`        | gRPC (:50051), REST (:3101)  | Customer accounts, wallet balances, fund reservations (`INV-001`), authentication (`/api/v1/auth/login`).                   |
| **`payment-service`**            | `apps/payment-service`            | `payment_db`        | REST (:3101), gRPC (:50053)  | Core payment aggregate lifecycle, obligation guards (`INV-002`), durable Saga orchestrator, University REST integration.    |
| **`verification-service`**       | `apps/verification-service`       | `verification_db`   | gRPC (:50052)                | OTP challenge lifecycle, cryptographic HMAC-SHA256 fingerprint verification (`INV-006`), rate limiting.                     |
| **`ledger-service`**             | `apps/ledger-service`             | `ledger_db`         | gRPC (:50054)                | Immutable double-entry general ledger (`journals`, `journal_entries`), balancing trigger (`INV-003`).                       |
| **`notification-service`**       | `apps/notification-service`       | `notification_db`   | Kafka Consumer, SMTP         | Asynchronous email delivery worker, delivery deduplication (`email_deliveries`), tiered retry queues.                       |
| **`history-projection-service`** | `apps/history-projection-service` | MongoDB `rs0`       | REST (:3106), Kafka Consumer | CQRS read store (`payment_history_cases`), real-time SSE stream (`GET /api/v1/events/stream`), authoritative gRPC fallback. |
| **`reconciliation-service`**     | `apps/reconciliation-service`     | `reconciliation_db` | REST (:3107), Worker         | Five-way distributed reconciliation, University terminal export pagination, accounting lag detection, orphan hold cleanup.  |

---

## 3. Core Architectural Decisions

### Decision 1: Authentication Co-location in Account Service

Customer identity and authentication (`LoginHandler`, `JwtAuthenticationAdapter`) are co-located in `account-service`. In this financial domain, a customer identity is inseparable from their primary wallet account. Standalone Auth extraction introduces unnecessary 2-phase distributed transaction overhead during customer registration without architectural benefit, as JWT bearer tokens are validated statelessly by downstream service guards via cryptographic HMAC verification.

### Decision 2: In-Process Orchestration-Based Saga (No External Orchestrator)

Distributed orchestration is owned entirely by `payment-service` using an internal durable state machine backed by `payment_sagas` and `payment_saga_steps` in `payment_db`. External orchestrators (Temporal, Camunda) were rejected to avoid heavy operational dependencies. The saga engine utilizes lease fencing (`claim_token`, `lease_until`), exponential backoff, and crash recovery.

### Decision 3: Zero Cross-Network Database Transactions

**Strict Invariant**: No database connection, lock, or transaction may be held open across gRPC, HTTP, or network boundaries.

- The hold-placement workflow is decoupled: obligation guard claimed in a local ACID transaction in `payment_db`, followed by a non-blocking gRPC call to `account-service`, followed by local persistence of the reservation outcome.
- Remote timeouts (`DEADLINE_EXCEEDED`, `UNAVAILABLE`) are treated as indeterminate outcomes; the orchestrator queries target query/intent APIs before attempting compensation.

### Decision 4: Account-First Capture Model (Financial Consistency)

Balance capture, reservation resolution, and an immutable financial audit operation are committed atomically within `account_db` first, followed by idempotent double-entry recording in `ledger_db`:

1. **Strong consistency** is enforced on the customer's wallet balance (`INV-001`).
2. **Eventual consistency with guaranteed forward recovery** is maintained with the general ledger (`INV-003`). Compensation is strictly forbidden once University accepts tuition.

### Decision 5: Five-Way Cross-Boundary Distributed Reconciliation

`reconciliation-service` continuously audits consistency across:

1. **Tuition vs. Payment**: Paginates University `/v1/banks/:bankId/tuition-confirmations` and matches against `payment-service`.
2. **Account vs. Ledger**: Detects accounting lag (> 60s) where Account captured funds but Ledger journal is missing (`ACCOUNTING_LAG_ALERT`).
3. **Orphan Hold Audit**: Detects active fund reservations older than 20 minutes with failed/expired payments (`ORPHAN_HOLD_ALERT`) and triggers automatic release.
4. **Quarantine & Redrives**: Manages unresolvable discrepancies in `settlement_quarantine` and records operator redrives in `work_redrives`.

---

## 4. Invariant Preservation Verification

| Invariant     | Description                                 | Technical Enforcement Mechanism                                                                                                  | Verification Evidence                                                                                  |
| :------------ | :------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| **`INV-001`** | Balances non-negative; active holds covered | PostgreSQL Check Constraint `CHECK (reserved_vnd <= posted_balance_vnd AND posted_balance_vnd >= 0)` + atomic conditional update | `TC-CON-01`: 10 concurrent requests, exactly 2 succeed, 8 fail with `INSUFFICIENT_FUNDS`, 0 overspend. |
| **`INV-002`** | At most one settlement per tuition debt     | Local `obligation_guards.obligation_id` PK in `payment_db` + remote `settlements.obligation_id UNIQUE` in `tuition_db`           | `TC-CON-02`: 5 concurrent requests, exactly 1 winner, 4 rejected with `GUARD_OCCUPIED`.                |
| **`INV-003`** | Exactly one double-entry debit per payment  | `journals.payment_id UNIQUE` in `ledger_db` + `verify_journal_balanced()` trigger                                                | Verified idempotent journal posting under network replays.                                             |
| **`INV-006`** | OTP single-use, 5-min TTL, globally unique  | Atomic conditional `UPDATE ... WHERE status = 'ACTIVE'` + filtered unique index on active fingerprints in `verification_db`      | Verified single winner under concurrent verification.                                                  |

---

## 5. Consequences & Trade-Offs

### Positive

- **Fault Isolation**: Outages in `notification-service`, `history-projection-service`, or `student-management` do not impede payment settlement.
- **Autonomous Scalability**: High-throughput read projections in MongoDB scale independently from core financial OLTP transactions.
- **Clear Database Ownership**: Zero shared tables, zero direct cross-database SQL queries, and zero distributed database transactions.

### Negative & Operational Requirements

- **Eventual Accounting Consistency**: General ledger postings lag balance capture by a few milliseconds. Mitigated by `ACCOUNTING_LAG_ALERT` drift auditing.
- **Multi-Service Deployment**: Requires managing 7 services with independent configuration and gRPC/Kafka connections. Mitigated by standardized Zod configuration schemas and unified Docker Compose topologies.

---

## Amendments (`WS-1` through `WS-11`)

1. **Persistence Standardization (`Decision 1`)**: All 6 stateful Banking microservices (`account-service`, `payment-service`, `verification-service`, `ledger-service`, `notification-service`, `reconciliation-service`) standardize on Prisma ORM schemas alongside explicit parameterized PostgreSQL row-locking SQL inside `UnitOfWork` boundaries.
2. **Gateway & Internal gRPC Isolation (`Decision 4` & `Decision 5`)**: Public customer endpoints are exposed via `:8080`, internal Admin & Reconciliation control planes are isolated on `127.0.0.1:8081`, and internal gRPC calls carry `x-internal-token`, `x-service-id`, per-RPC caller allowlists (`ClaimOtpDelivery` restricted to `notification-service`), and mandatory 3s default deadlines.
3. **Legacy Monolith Retirement (`Decision 2`)**: `apps/banking` and `compose.yaml` have been retired; the 7-microservice architecture is the sole supported Banking runtime.
