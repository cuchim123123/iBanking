# ADR-0010 — Kafka-Based Asynchronous Orchestrated Saga, Anti-Corruption Layer, and Invariant Decoupling

**Status:** Proposed  
**Date:** 2026-11-18  
**Scope:** Distributed Financial Transaction Architecture across `payment-service`, `account-service`, and `ledger-service`, Anti-Corruption Layer for University Integration, and Kafka Asynchronous Command/Reply Protocol.

---

## 1. Context and Problem Statement

In ADR-0009, iBanking decomposed the Banking monolith into 7 microservices using synchronous binary gRPC for internal coordination between Payment Service and participants (Account Service and Ledger Service).

While synchronous gRPC provides deterministic sub-millisecond roundtrips, it introduces synchronous runtime coupling:

1. `Payment Service` holds active HTTP connections or threads while waiting for remote participant RPCs.
2. In-flight network partitions during gRPC calls create indeterminate states requiring complex timeout handling.
3. The normal progression of Sagas during transient external delays or restarts required database polling (`claimNextRunnable` with `FOR UPDATE SKIP LOCKED`).

We require a solution where:

- `Payment Service` remains the centralized Saga Orchestrator.
- Communication between Payment, Account, and Ledger services is asynchronous, event-driven, and decoupled via Kafka.
- Normal Saga progression is 100% event-driven, without relying on database polling.
- External University REST integration is preserved and decoupled from Kafka consumers.
- Financial invariants (`INV-001`, `INV-002`, `INV-003`) remain strictly enforced at the database engine level, independent of Kafka partition ordering.
- External University DTOs are prevented from leaking into domain entities via an explicit Anti-Corruption Layer (ACL).

---

## 2. Decision

### Decision 1: Orchestrated Command/Reply via Kafka Topics

We adopt an **Orchestrated Asynchronous Messaging Pattern** (Command/Reply) via Kafka:

- `Payment Service` is the sole Orchestrator.
- Commands are directed messages sent to dedicated command topics:
  - `banking.account.commands.v1` (partitioned by `accountId`)
  - `banking.ledger.commands.v1` (partitioned by `paymentId`)
- Replies are directed outcome messages sent to reply topics:
  - `banking.account.replies.v1` (partitioned by `paymentId`)
  - `banking.ledger.replies.v1` (partitioned by `paymentId`)
- Public domain facts are emitted to integration event topics (`banking.payment.events.v1`, `banking.email.requests.v1`) for CQRS projectors and notifications.

### Decision 2: Anti-Corruption Layer (ACL) for External University System

We introduce an explicit ACL in `apps/payment-service/src/payment/infrastructure/acl/university/`:

- `UniversityGatewayPort` / `HttpUniversityGatewayAdapter`: Encapsulates external HTTP REST communication (`PUT /v1/banks/...`, `GET /v1/obligations/...`).
- `UniversitySettlementTranslator`: Translates external University HTTP/JSON responses into a pure domain concept: `UniversitySettlementDecision` (`CONFIRMED`, `PENDING_ASYNC`, `DEFINITIVELY_DECLINED`).
- External concepts (`Submission`, `requestEnvelope`, `digest`, `partnerBankId`) are forbidden from appearing in the internal `Payment` domain aggregate or `PaymentSaga` state machine.

### Decision 3: Decoupled University REST Dispatch (Non-Blocking Kafka Consumers)

- Kafka reply consumers in `Payment Service` MUST NOT invoke external HTTP endpoints synchronously.
- When `ReserveFundsReply(SUCCESS)` is consumed, the consumer transitions the Saga to `DISPATCH_UNIVERSITY`, commits the database transaction, and commits the Kafka offset immediately (<5ms).
- An asynchronous `UniversityDispatchRunner` executes the HTTP REST call, translating the result via the ACL and writing the next command (`CaptureFundsCmd`) to the outbox.

### Decision 4: Idempotent Transactional Inbox/Outbox & Offset Commits

- Participants (`Account Service`, `Ledger Service`) process commands within a single ACID transaction:
  1. Insert into `consumer_inbox` (`ON CONFLICT DO NOTHING`).
  2. Execute domain mutation (with `SELECT ... FOR UPDATE` row locks).
  3. Write reply to service-local outbox table (`*_outbox_events`).
  4. Commit database transaction.
  5. Commit Kafka consumer offset.
- If a command is redelivered, the `consumer_inbox` conflict triggers a replay of the existing outbox reply without re-executing domain mutations.

### Decision 5: Database-Enforced Invariants Independent of Kafka

- `INV-001` (Balance $\ge 0$, Holds Covered): Enforced by PostgreSQL check constraints (`posted_balance_vnd >= 0`, `reserved_vnd <= posted_balance_vnd`) and pessimistic row locks in `account_db`.
- `INV-002` (Single Settlement per Obligation): Enforced by `obligation_guards.obligation_id` PRIMARY KEY unique constraint in `payment_db`.
- `INV-003` (Balanced Double-Entry): Enforced by `verify_journal_balanced()` trigger on `ledger_db.journal_entries`.

### Decision 6: Account-First Capture (Point of No Return)

Once University settlement is `CONFIRMED`, the Saga enters forward recovery only. Funds in Account Service are captured. If Ledger Service experiences prolonged unavailability, the captured funds are **never** released; the Saga retries `PostJournalCmd` indefinitely, and `Reconciliation Service` alerts operations via `ACCOUNTING_LAG_ALERT`.

---

## 3. Consequences

### Positive:

- **Decoupled Runtimes**: Services do not hold synchronous network sockets open to each other; participant downtime does not cause immediate cascading HTTP failures.
- **Event-Driven Responsiveness**: Normal saga progression advances immediately upon Kafka message arrival.
- **Clean Domain Models**: Domain aggregates are pure and shielded from University JSON schemas and Kafka headers via the ACL.
- **Strict Invariant Guarantees**: Database engine constraints prevent financial corruption even under extreme Kafka partition reordering or broker failovers.

### Negative / Trade-offs:

- **Higher Message Latency vs Direct gRPC**: A complete payment takes $\sim 80\text{–}180\text{ ms}$ across Kafka command/reply hops compared to $\sim 20\text{–}50\text{ ms}$ over direct loopback gRPC. (Acceptable for tuition payments).
- **Dual Outbox Connectors**: Requires running CDC outbox relays across three distinct logical databases (`payment_db`, `account_db`, `ledger_db`).

---

## Amendment (`WS-4` & `WS-5`, Superseded for Outbox Publishing on 2026-11-25): Debezium WAL CDC Restoration, Cross-Replica Saga Wake-Up & Dual-Pool Bulkhead

- **Debezium WAL CDC Restored (Banking-Only):** All 5 producing Banking logical databases (`payment_db`, `account_db`, `ledger_db`, `verification_db`, `notification_db`) stream insert-only outbox events (`*_outbox_events`) directly from PostgreSQL logical WAL via `debezium-connect` (`quay.io/debezium/connect:2.7.3.Final`, 5 `pgoutput` filtered-publication connectors, `EventRouter` SMT, `tombstones.on.delete=false`, `poll.interval.ms=10`, per-DB `debezium_heartbeat` + `Filter` SMT for safe LSN advancement). Application polling `TransactionalOutboxRelay` is removed; bounded `OutboxRetentionPruner` performs advisory-locked TTL pruning (`OUTBOX_RETENTION_HOURS=24`, `OUTBOX_PRUNE_INTERVAL_MS=600000`). External University (`tuition-db`, `student-db`) remains strictly REST/Webhook with zero Debezium.
- **Consumers & Inbox:** Preserves `TransactionalKafkaConsumer` (`autoCommit: false`, Zod DLQ quarantine to `banking.saga.dlq.v1`, cached-reply `consumer_inbox`) and `PaymentSaga` `active_command_id` fencing (clearing `activeCommandId` on non-`SUCCESS` retries to eliminate cached-reply livelocks).
- **Saga Wake-Up & Dual-Pool Concurrency (`PaymentSagaRunner`):** Replaces detached `VerifyOtpHandler` `executeStep()` calls with `PostgresSagaWakeUpAdapter` (`LISTEN/NOTIFY` across replicas + 0ms local wake-up + coalesced `wakeRequested` flags + `SAGA_POLL_INTERVAL_MS=2000` recovery/scheduling poll) and splits Saga execution into a bounded General Pool (`SAGA_WORKER_CONCURRENCY=8`) and an isolated University HTTP Bulkhead (`SAGA_UNIVERSITY_CONCURRENCY=4` + `TUITION_MAX_CONNECTIONS=16`).
