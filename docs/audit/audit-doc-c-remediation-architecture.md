# Document C: Remediation Architecture (Finalized)

**Audit Navigation:** [Doc A: Architecture](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-a-architecture-and-workflows.md) | [Doc B: Verified Findings Register](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-b-verified-findings-register.md) | **Doc C: Remediation Architecture** | [Doc D: Implementation Plan](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-d-implementation-plan.md) | [Doc E: Verification & Fault-Injection Plan](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-e-verification-and-fault-injection-plan.md) | [Doc F: Executive Assessment](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-f-executive-assessment.md)

---

## 1. Finalized Target Architecture & Confirmed Decisions

The **existing microservices architecture (`compose.microservices.yaml`) is the sole target architecture**. All five confirmed architectural decisions are locked in:

1. **Standardize on Prisma ORM Across All Banking PostgreSQL Services:** Adopt per-service `prisma/schema.prisma`, isolated generated clients (`@prisma/client-{account,payment,verification,ledger,notification,reconciliation}`), and `prisma.$transaction` across all 6 Banking PG microservices (matching `apps/tuition` and `apps/student-management`), retaining parameterized `$queryRaw`/`$executeRaw` (or TypedSQL) strictly inside Infrastructure repositories for PostgreSQL concurrency primitives (`FOR UPDATE`, `FOR UPDATE SKIP LOCKED`, `pg_advisory_xact_lock`, `ON CONFLICT ... DO NOTHING RETURNING`, `clock_timestamp()`). Versioned SQL migrations (`runSqlMigrations()`) remain authoritative for triggers, `CHECK` constraints, and partial unique indexes.
2. **Retire Legacy Monolith (`apps/banking` & `compose.yaml`):** Remove `apps/banking`, `compose.yaml`, `compose.faults.yaml`, monolith gateway templates, unused Debezium connector configs, and dead `durability.html` UI after migrating all valuable functionality (`RebuildReadModelService`, `seed-local.mjs`, diagram validators, and real-infrastructure E2E/settlement/SSE tests).
3. **Keep University Simple, Independent & REST-Only:** `tuition` and `student-management` remain separate external systems communicating with Banking exclusively over REST. Zero Kafka, Debezium, or MongoDB infrastructure is added to University. Banking's MongoDB read model projects strictly Banking-owned events enriched with persisted payment-time snapshots (`studentId`, `studentName`, `amountVnd`, `obligationVersion`) and University REST lookups where needed. `ADR-0008` is amended accordingly.
4. **Minimal, Sufficient Internal gRPC Security:** Lightweight per-service credentials (`x-service-id`, `x-service-token`) validated by a shared NestJS/gRPC server interceptor in `packages/runtime/grpc.ts` with an explicit **per-RPC caller allowlist matrix**, mandatory 3s default call deadlines, and Docker `internal: true` networks — zero PKI or mTLS complexity in local development, with production TLS/mTLS requirements explicitly documented.
5. **Gateway Isolation (`:8080` Customer Public Edge vs. `:8081` Internal Admin/Operations Gateway):** Customer-facing APIs and SPA stay on `:8080` (blocking `/admin.html`, `/api/admin/*`, and `/api/v1/reconciliation*` with `404`). Banking Admin (`/admin.html`, `/api/admin/v1/accounts*`) and Reconciliation (`/api/v1/reconciliation*`) move to a dedicated internal-only gateway on `127.0.0.1:8081` enforcing `AdminAuthGuard` (fail-closed `403`), strict `ZodValidationPipe`, body limits, and security headers.

**Strict Non-Goals (Zero Unjustified Infrastructure):** Do NOT introduce Event Sourcing, 2PC, Redis, distributed lock managers, Debezium Connect, PKI/mTLS cert managers, or additional microservices.

```mermaid
flowchart TB
    subgraph PublicEdge["Public Customer Edge (:8080)"]
        WebSPA["web SPA (Customer Only)"]
        GWPub["Nginx Customer Listener (:8080)"]
    end

    subgraph InternalOps["Internal Operations Gateway (127.0.0.1:8081)"]
        AdminUI["web SPA (/admin.html)"]
        GWAdmin["Nginx Admin Listener (:8081)"]
    end

    subgraph Banking["Banking Microservices (Prisma + Isolated Logical PG DBs)"]
        Acct["account-service (:3105 HTTP, :50051 gRPC Auth)"]
        Pay["payment-service (:3101 HTTP, :50053 gRPC Auth)"]
        Ver["verification-service (:50052 gRPC Auth, :3108 Health)"]
        Led["ledger-service (:50054 gRPC Auth, :3109 Health)"]
        Notif["notification-service (Kafka Worker, :3110 Health)"]
        Proj["history-projection-service (:3106 HTTP/SSE)"]
        Rec["reconciliation-service (:3107 HTTP)"]
    end

    subgraph University["External University System (REST Only, Independent)"]
        Tuit["tuition (:3102 HTTP, Prisma + tuition-db)"]
        Stud["student (:3104 HTTP, Prisma + student-db)"]
    end

    subgraph Infra["Core Infrastructure (internal: true networks)"]
        PG["banking-db (6 RBAC Logical DBs)"]
        Mongo["banking-read-mongo (Mongo 7 rs0)"]
        Kafka["Apache Kafka (Manual-Commit + DLQs)"]
        Mail["Mailpit SMTP"]
    end

    WebSPA --> GWPub
    GWPub -->|"auth, me, wallet"| Acct
    GWPub -->|"POST/GET :id payments, students"| Pay
    GWPub -->|"GET /payments, /:id/timeline, SSE"| Proj

    AdminUI --> GWAdmin
    GWAdmin -->|"/api/admin/v1/accounts*"| Acct
    GWAdmin -->|"/api/v1/reconciliation*"| Rec

    Pay -->|"gRPC (token + 3s deadline): getWallet"| Acct
    Pay -->|"gRPC (token + 3s deadline): create/verifyChallenge"| Ver
    Pay -->|"HTTP REST (Unified ACL)"| Tuit
    Tuit -->|"HTTP Callback (token)"| Pay
    Stud <-->|"HTTP REST sync"| Tuit

    Pay <-->|"Kafka commands/replies + payment events"| Kafka
    Acct <-->|"Kafka commands/replies + customer/account events"| Kafka
    Led <-->|"Kafka commands/replies"| Kafka
    Ver -->|"Kafka: email.requests + verification.events"| Kafka
    Kafka -->|"email requests/retries + verification recovery"| Notif
    Kafka -->|"verification.otp-verified/failed"| Pay
    Notif -->|"gRPC (notification-only): ClaimOtpDelivery"| Ver
    Notif -->|"SMTP (outside PG TX)"| Mail
    Notif -->|"Kafka: email.delivery-recorded"| Kafka
    Kafka -->|"Banking-only events"| Proj
    Proj -->|"gRPC fallback (watermark-checked)"| Pay

    Rec -->|"HTTP REST export/inquire"| Tuit
    Rec -->|"gRPC read-only discovery"| Acct
    Rec -->|"gRPC read-only"| Led
    Rec -->|"gRPC fenced recovery (NO direct account release!)"| Pay

    Acct & Pay & Ver & Led & Notif & Rec --- PG
    Proj --- Mongo
```

---

## 2. Core Architectural Decisions & Self-Reviewed Correctness Designs

### AD-1: Single Authoritative Kafka-Orchestrated Saga (No Dual gRPC Path)

- Delete all legacy synchronous gRPC Reserve/Capture/Release/PostJournal branches from `PaymentSagaOrchestrator`.
- Synchronous gRPC is strictly bounded to:
  1. **Interactive low-latency read/UX operations:** `GetWallet`, `CreateChallenge`, `VerifyChallenge`, `ClaimOtpDelivery`.
  2. **Read-only projection/reconciliation discovery:** `GetPayment`, `GetPaymentTimeline`, `GetPayerWatermark`, `ListPaymentsByPayer`, `GetReservation`, `ListActiveReservationsOlderThan`, `ListCapturedReservationsSince`, `GetJournal`.
  3. **Authoritative Saga-fenced operational recovery (called ONLY by `reconciliation-service`):** `RecoverPaymentOutcome`, `RequestSafeHoldResolution`, `RedriveStalledSaga` on `payment-service`.

---

### AD-2: Prisma ORM + Parameterized SQL Concurrency Boundary (Clean Architecture Preserved)

- **Domain & Application Layers:** Zero imports of `@prisma/*`, `pg`, `@nestjs/common`, or `@ibanking/runtime` crypto/IO helpers.
- **Infrastructure Layer (per Banking PG service):**
  - `apps/<service>/migrations/NNNN_*.sql`: Authoritative DDL executed via `runSqlMigrations()` (`schema_migrations` + `pg_advisory_xact_lock`). Preserves `CHECK` constraints, partial unique indexes, and PostgreSQL triggers (`verify_journal_balanced`, immutability triggers).
  - `apps/<service>/prisma/schema.prisma`: Models 1:1 with the service's logical DB, generating isolated `@prisma/client-<service>`.
  - `PrismaService` extending `PrismaClient` via `buildPrismaClientOptions(config)` (`packages/runtime/postgres.ts`) with explicit connection/query timeouts and error logging.
  - **Transaction-scoped `UnitOfWorkPort`:**
    ```ts
    export interface PaymentUnitOfWorkPort {
      execute<T>(
        work: (repos: {
          payments: PaymentRepositoryPort;
          sagas: PaymentSagaRepositoryPort;
          guards: ObligationGuardRepositoryPort;
          operations: PaymentOperationsPort;
          inbox: ConsumerInboxPort;
          universityInbox: UniversityInboxPort;
          quarantine: SettlementQuarantinePort;
          outbox: PaymentOutboxPort;
        }) => Promise<T>,
      ): Promise<T>;
    }
    ```
    Implemented via `prisma.$transaction(async (tx) => ...)` instantiating transaction-scoped Prisma repositories (`new PrismaPaymentRepository(tx)`). No `Prisma.TransactionClient` or `PoolClient` ever leaks out of Infrastructure!
  - **Where Parameterized `$queryRaw` / `$executeRaw` (or TypedSQL) is Used Inside Infrastructure:**
    - `SELECT ... FOR UPDATE` and `FOR UPDATE SKIP LOCKED`
    - `pg_advisory_xact_lock(...)`
    - `INSERT ... ON CONFLICT (...) DO NOTHING RETURNING ...` (`payment_operations`, `obligation_guards`, `journals`, `consumer_inbox`, `payer_watermarks`)
    - Conditional OCC updates (`UPDATE payments ... WHERE id = $1 AND version = $2`, `UPDATE payment_sagas ... WHERE id = $1 AND claim_token IS NOT DISTINCT FROM $10 AND version = $11`)
    - Authoritative DB clock `clock_timestamp()`
  - **Outbox Relay Connection Isolation:** `TransactionalOutboxRelay` uses **one dedicated `pg.Client`** per service (separate from Prisma's query pool) solely to hold the session-scoped leader advisory lock (`pg_try_advisory_lock`) without depleting Prisma's pool or leaking advisory locks onto pooled connections.

---

### AD-3: Race-Safe Durable Cross-Service Handoffs (Initiation `B1`/`B6`/`B7` & Verification `B2`/`B3`)

#### 1. Payment-First Initiation With Leased Two-Phase Idempotency

1. **Pre-TX Lookup (Read-Only):** Call `UniversityGatewayPort.lookupObligation(invoiceId)` (capturing `studentId`, `studentName`, `amountVnd`, `obligationVersion` and validating `input.studentId === obligation.studentId`) and `AccountClientPort.getWallet(payerId)` (3s gRPC deadline; infra errors -> `503 DEPENDENCY_UNAVAILABLE`).
2. **TX 1 (`payment_db` via Prisma `$transaction`):**
   - Acquire `pg_advisory_xact_lock(hashtext('initiate:' || payerId))` (serializes issuance rate limit AND same-key admission per payer!).
   - Admit `(payer_id, 'INITIATE', key)` into `payment_operations` (`INSERT ... ON CONFLICT DO NOTHING RETURNING *`):
     - If conflict -> `SELECT ... FOR UPDATE`:
       - `fingerprint !== expected` -> throw `409 IDEMPOTENCY_KEY_CONFLICT`.
       - `status === 'COMPLETED'` -> return stored `response` immediately.
       - `status === 'IN_PROGRESS' && lease_until > clock_timestamp()` -> return `409 IDEMPOTENCY_IN_PROGRESS` with `Retry-After: 2`.
       - `status === 'IN_PROGRESS' && lease_until <= clock_timestamp()` -> atomically extend `lease_until = clock_timestamp() + interval '10 seconds'` and **resume** using the already-persisted `payment_id` (skipping duplicate payment creation!).
     - If new -> allocate `paymentId = uuidv7()`, enforce `countRecentIssuances(payerId, config.OTP_ISSUANCE_WINDOW_SECONDS) < config.OTP_ISSUANCE_LIMIT`, verify no active `obligation_guards` row (`409 OBLIGATION_PAYMENT_IN_PROGRESS` / `INVOICE_ALREADY_PAID`), persist `payments(status = 'PENDING_OTP', otp_expires_at = clock_timestamp() + OTP_TTL)`, `payment_sagas(status = 'AWAITING_OTP', step = 'REVALIDATE')`, `payment_operations(status = 'IN_PROGRESS', payment_id = paymentId, lease_until = now + 10s)`, **AND** append `banking.payment.initiated.v1` (carrying persisted `studentId`, `studentName`, `amountVnd`, `otpExpiresAt`) to `payment_outbox_events` in **TX 1**!
     - _(Why emit `initiated.v1` in TX 1? Because if TX 1 commits, `CreateChallenge` commits & emails OTP, and TX 2 crashes, the customer can still verify the OTP — emitting `initiated.v1` in TX 1 guarantees MongoDB never sees `otp-verified.v1` before `initiated.v1`!)_
3. **Idempotent Verification RPC:** Call `VerificationClient.createChallenge(payment_id, payer_id, recipient_email, amount_vnd, max_expires_at)` (3s deadline). `CreateChallengeHandler` is **idempotent on `payment_id`**: if an `ACTIVE` challenge already exists for `payment_id`, return its `expiresAt` without creating a second challenge or sending a second email. On `otp_active_code` collision, run up to 8 CSPRNG attempts (`000000..999999`), lazily expiring any colliding `ACTIVE` row where `expires_at <= clock_timestamp()`, using DB `clock_timestamp()` and lowercase `paymentId` for AES-GCM AAD.
4. **TX 2 (`payment_db`):** Update `payments.otp_expires_at = challenge.expiresAt` (if tighter) and finalize `payment_operations(status = 'COMPLETED', response = { paymentId, status: 'PENDING_OTP', otpExpiresAt })`.
5. **Orphan/Expiry Cleanup:** Periodic `PendingOtpSweeper` in `payment-service` marks `PENDING_OTP` rows where `COALESCE(otp_expires_at, created_at + interval '6 minutes') <= clock_timestamp()` as `EXPIRED`, marks their `AWAITING_OTP` saga `FAILED`, and emits `banking.payment.expired.v1`. `OtpExpirySweeper` in `verification-service` marks expired `ACTIVE` challenges `EXPIRED` and scrubs `otp_delivery_payloads.encrypted_otp = NULL`.

#### 2. Race-Safe Synchronous + Asynchronous OTP Verification Handoff (`B2` + `B3`)

To eliminate the subtle race between synchronous `VerifyOtpHandler` TX 2 and asynchronous Kafka recovery (`banking.verification.otp-verified.v1`), **both paths converge on one idempotent `ActivateVerifiedPayment` transition**:

1. **TX 1 (`payment_db`):** Admit `(payer_id, 'VERIFY', key)` into `payment_operations` (`IN_PROGRESS` + 10s `lease_until` + HMAC fingerprint of `[paymentId, otp]`). If `COMPLETED` -> replay stored response (including stored `INVALID_CODE`!). Lock `payments` `FOR UPDATE`: verify `payerId` ownership; if `status !== 'PENDING_OTP'` on a **new** `Idempotency-Key` -> finalize `payment_operations` and return `409 PAYMENT_ALREADY_FINALIZED` immediately (never calling Verification, never returning `202`!).
2. **Verification RPC (`VerifyChallenge(payment_id, otp_code, verify_idempotency_key)` — 3s deadline):**
   - Inside `verification_db` Prisma `$transaction`: lock `otp_challenges FOR UPDATE`, evaluate expiry via PostgreSQL `clock_timestamp()`, enforce configurable `OTP_ATTEMPT_LIMIT`.
   - If `otp_verifications` row already exists (`status = 'CONSUMED'`): return `SUCCESS` **ONLY IF** `timingSafeEqual(candidateFingerprint, prev.codeHash)` **AND** `prev.verify_idempotency_key === command.verifyIdempotencyKey` (same-key retry recovery); otherwise return **`ALREADY_CONSUMED`** (completely closing **B3**!).
   - On `SUCCESS`: mark `CONSUMED`, insert `otp_verifications(payment_id, code_hash, verify_idempotency_key, 'SUCCESS')`, scrub `otp_delivery_payloads.encrypted_otp = NULL`, AND append `banking.verification.otp-verified.v1` (carrying `paymentId`, `payerId`, `verifyIdempotencyKey`, `verifiedAtUs`) to `otp_outbox_events` (`banking.verification.events.v1`).
   - On `EXPIRED`/`LOCKED`: mark `otp_challenges` accordingly, scrub `encrypted_otp`, and append `banking.verification.otp-failed.v1` (`reason: 'EXPIRED' | 'LOCKED'`) to `otp_outbox_events`.
3. **Sync Fast Path (`VerifyOtpHandler` TX 2) & Async Recovery Path (`PaymentVerificationEventConsumer` on `banking.verification.events.v1` — wired in Phase 2 AFTER `TransactionalKafkaConsumer` is hardened!):**
   - **Shared `ActivateVerifiedPayment(paymentId, payerId, verifyIdempotencyKey, tx)`:** Locks `payments` -> `payment_sagas` `FOR UPDATE`.
     - If `payment.status === 'PENDING_OTP'`: transitions `payment.markProcessing()`, activates `payment_sagas` (`AWAITING_OTP -> RUNNING`, `step = 'REVALIDATE'`, `next_attempt_at = now`), marks `payment_operations(payerId, 'VERIFY', verifyIdempotencyKey)` as `COMPLETED` with `{ paymentId, status: 'PROCESSING' }`, appends `banking.payment.otp-verified.v1`, and wakes `PaymentSagaRunner` post-commit.
     - If `payment.status ∈ {PROCESSING, AWAITING_UNIVERSITY, SUCCEEDED}` (meaning the _other_ path won the race 10ms earlier!):
       - **Async consumer:** Treats as strict **idempotent no-op** (does NOT emit a second `banking.payment.otp-verified.v1`).
       - **Sync `VerifyOtpHandler` TX 2:** Ensures `payment_operations(payerId, 'VERIFY', key)` is `COMPLETED` with `{ paymentId, status: 'PROCESSING' }` and returns **`202 Accepted`** cleanly (zero HTTP 500 on race!).
   - On `INVALID_CODE` in `VerifyOtpHandler` TX 2: persists `INVALID_CODE` + `remainingAttempts` in `payment_operations(COMPLETED)` so same-key retries never burn extra attempts.
   - On `EXPIRED`/`LOCKED` (in TX 2 OR async `banking.verification.otp-failed.v1`): if `payment.status === 'PENDING_OTP'`, atomically marks `payments` (`EXPIRED`/`FAILED`) + `payment_sagas` (`FAILED`) + `payment_operations` + appends `banking.payment.expired.v1`/`failed.v1`.

---

### AD-4: Outbox Delivery & Consumer Inbox — At-Least-Once Transport, Effectively-Once Business Effects

- **Outbox (`TransactionalOutboxRelay`):**
  - Single dedicated `pg.Client` (outside Prisma's pool) holds `pg_try_advisory_lock(hashtext('outbox-relay:' || tableName))` with liveness check & reconnect on error.
  - **TX 1 (no Kafka I/O):** Select up to 50 rows where `published_at IS NULL AND quarantined_at IS NULL AND next_attempt_at <= clock_timestamp()` AND `NOT EXISTS` an earlier unpublished row for the same `(topic, partition_key)` with `next_attempt_at > clock_timestamp()`, ordered by `(occurred_at ASC, id ASC)`.
  - **Outside TX:** Publish per topic via `kafka.producer({ idempotent: true, allowAutoTopicCreation: false, retry: { retries: 5 } })`.
  - **TX 2:** Immediately mark succeeded row IDs `published_at = clock_timestamp()`. For failed topics/rows, increment `relay_attempts`, set exponential `next_attempt_at`, and set `quarantined_at = clock_timestamp()` after `max_relay_attempts` with critical alert.
  - **Shutdown:** `async stop()` awaits active batch, unlocks advisory lock, and closes client cleanly.
- **Consumer Inbox (`consumer_inbox` in `account_db`, `ledger_db`, `payment_db`):**
  - Columns: `(consumer_name, event_id) PK, event_type, payload_hash bytea NOT NULL, reply_envelope jsonb, processed_at timestamptz`.
  - Inside Prisma `$transaction` (executed by an Application Use Case, not Presentation): insert/lock `(consumer_name, event_id)`.
    - If duplicate: assert `timingSafeEqual(stored.payload_hash, incomingHash)` (else throw `InboxPayloadConflictError` -> DLQ without executing domain logic!), **skip domain handler completely**, and re-append `stored.reply_envelope` (exact original `replyId`) to outbox!
    - If new: execute domain handler, construct deterministic reply, save `reply_envelope` on `consumer_inbox`, append outbox, commit TX, and only THEN manually `commitOffsets(offset + 1n)`.

---

### AD-5: Concurrency, Lock Ordering & Saga Fencing Matrix

| Service DB            | Authoritative Concurrency Strategy                                                                                                     | Canonical Lock Order & Fencing Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`account_db`**      | Pessimistic `FOR UPDATE` + `CHECK` constraints (`posted >= 0`, `reserved >= 0`, `reserved <= posted`) + `ON DELETE RESTRICT`           | ALWAYS lock **`accounts` FIRST**, then **`fund_reservations`**. `UpdateCustomerAccountHandler` updates ONLY `posted_balance_vnd` (`WHERE id = $1 AND $2 >= reserved_vnd`) and logs `account_operations`. `ReserveFunds` checks `fund_reservations` _after_ locking `accounts` and returns `ALREADY_RESERVED` ONLY when `ACTIVE` + matching `(accountId, amountVnd)`.                                                                                                                                                                                        |
| **`ledger_db`**       | `journals(payment_id UNIQUE)` + `ON CONFLICT DO NOTHING RETURNING id` + append-only & full balance triggers                            | Trigger `verify_journal_balanced()` fires on `INSERT OR UPDATE OR DELETE`, validates `OLD.journal_id` & `NEW.journal_id` for `sum = 0 AND count >= 2`; `BEFORE UPDATE OR DELETE` blocks mutation/deletion; `ON DELETE RESTRICT`. Duplicate `payment_id` validates exact `(operation, payerAccountId, amountVnd)` or throws `JournalConflictError`.                                                                                                                                                                                                          |
| **`payment_db`**      | Pessimistic `FOR UPDATE` + Optimistic `WHERE version = $expected` + Lease/Version fencing + `SUCCEEDED` trigger + partial unique index | ALWAYS lock **`payments` FIRST**, then **`payment_sagas`**, then **`obligation_guards`**. Workers pass their own `workerClaimToken` (`claim_token = $workerToken AND version = $expectedVersion`, never `row.claim_token`). Every command dispatch transitions directly to `AWAITING_*_REPLY` with `active_command_id` persisted in the same TX and `next_attempt_at = now + COMMAND_TIMEOUT_MS` (15s). `StaleWorkerError` caught cleanly in runners. `obligation_guards` claimed atomically with `AWAITING_RESERVE_REPLY` and **retained** on `SUCCEEDED`. |
| **`verification_db`** | Pessimistic `FOR UPDATE` + `otp_active_code` partial unique index + DB `clock_timestamp()`                                             | Bounded 8-attempt collision retry reclaiming expired `ACTIVE` rows; `ClaimOtpDelivery` requires `AND claimed_at IS NULL` & rejects `LOCKED`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| **`tuition_db`**      | Existing `confirmation_operations` PK + `settlements(obligation_id UNIQUE)` + `publish_terminal_confirmation` advisory lock            | Extend `publish_terminal_confirmation` trigger to `BEFORE INSERT OR UPDATE OR DELETE` (`0005_protect_terminal_deletes.sql`) so admin actions cannot erase published terminal evidence.                                                                                                                                                                                                                                                                                                                                                                      |

---

### AD-6: Authoritative Event Sequencing, Banking-Only MongoDB Projection & SSE (`F1`–`F3`)

To eliminate cross-DB watermark collisions **without** any distributed sequence generator:

1. **Single-Owner Payment Watermark (`payment_db.payer_watermarks`):**
   - `PostgresPaymentOutboxRepository.append()` increments `payer_watermarks(payer_id)` **EXCLUSIVELY** for events targeting `KAFKA_TOPICS.PAYMENT_EVENTS` (`banking.payment.*`)!
   - **CRITICAL INVARIANT:** `banking.email.receipt-requested.v1` (topic `EMAIL_REQUESTS`) and Saga commands (`ACCOUNT_COMMANDS`, `LEDGER_COMMANDS`) MUST NEVER increment `payer_watermarks` — otherwise `ProjectorRunner` (which never consumes those topics) would permanently stall `paymentMaxContiguousSeq` at `N - 1` on every succeeded payment!
2. **Independent Per-Domain Projection Watermarks in MongoDB (`history-projection-service`):**
   - **`banking.payment.*` -> `payer_projection_watermarks[payerId].paymentMaxContiguousSeq`:** Advances strictly contiguously from `payment_db`'s monotonic `payerSeq`. `CqrsPaymentStatusRouter`, `CqrsPaymentTimelineRouter`, and `CqrsPaymentHistoryRouter` compare `mongo.paymentMaxContiguousSeq >= paymentService.getPayerWatermark(payerId)` to decide whether Mongo is fresh or must fall back to `payment-service` gRPC (`GetPayment`, `GetPaymentTimeline`, `ListPaymentsByPayer`).
   - **`banking.customer.*` / `banking.account.*` -> `customer_snapshots`:** Fenced strictly by monotonic `customer.version` / `account.version` from `account_db` — never writes to `paymentMaxContiguousSeq`.
   - **`banking.email.delivery-recorded.v1` (from `notification_outbox_events`) -> `payment_history_cases`:** Applied idempotently by `(paymentId, kind, statusRank)` — never writes to `paymentMaxContiguousSeq`.
   - **No University Kafka Topics (`Decision 3`):** Remove dead `tuition.obligation.events.v1` and `student.profile.events.v1` subscriptions from `ProjectorRunner`. `banking.payment.initiated.v1` carries the validated payment-time tuition/student snapshot (`studentId`, `studentName`, `amountVnd`, `obligationVersion`), and `captured.v1` marks `tuition.status = 'PAID'` (immutable against stale enrichment).
   - **Idempotency & Rebuild:** Treat MongoDB `E11000` on `processed_events` as idempotent no-op. Implement microservices `RebuildReadModelService` CLI (`pnpm ops:rebuild-read-model`) reading paginated snapshots via read-only gRPC from `account-service`, `payment-service`, `ledger-service`, and `notification-service` into MongoDB with incremented watermark `generation`.
3. **Accurate Scalable SSE (`F3`):**
   - `MongoSseCatchupDao` explicitly maps `captured.v1 -> SUCCEEDED`, `failed.v1 -> FAILED`, `expired.v1 -> EXPIRED`, `hold-placed.v1 -> AWAITING_UNIVERSITY` (aligned with `apps/web` Zod), `otp-verified.v1 -> PROCESSING` (with full `obligationId`/`amountVnd` from Mongo/event), reads real `deliveryStatus`, streams `EMAIL_EVENTS` & `balance.updated`, and emits latest active payments + current balance snapshot on initial connect/reconnect.
   - `SseBrokerService` tracks payment dedupe by `payerSeq` (`payment_db` monotonic counter — so Payment #2 has strictly higher `payerSeq` than Payment #1!) AND tracks `balance.updated` separately by `accountVersion`.
   - `SseKafkaConsumerRunner` uses per-instance `groupId: banking-sse-${instanceId}-v1` + startup retry + runtime Kafka health watchdog emitting `mode: 'fallback'`.
   - `docker/gateway/nginx.conf`: `:8080` sets `chunked_transfer_encoding on; gzip off; proxy_send_timeout 3600s;` on `/api/v1/events/stream` and method-aware routing sending `GET /api/v1/payments` -> `history_projection_upstream` and `POST /api/v1/payments` -> `payment_upstream`.

---

### AD-7: Authoritative Reconciliation — Detection vs. Saga-Fenced Repair (`E1`–`E3`)

- `reconciliation-service` NEVER mutates `account_db` or `ledger_db` directly.
- All University terminal outcomes (`ReconcileTerminalsHandler` lost-callback recovery) and stale-hold resolutions (`AuditOrphanHoldsHandler`) flow through **one unified `ApplyUniversityOutcomeUseCase` / `RequestSafeHoldResolutionUseCase`** on `payment-service` (serialized via `payments` -> `payment_sagas` `FOR UPDATE` + PONR invariant + `dispatch_permitted_at` / University `PUT /closure` proof).
- `ReconciliationRunner` acquires `pg_try_advisory_lock`, maintains monotonic `reconciliation_cursors(worker_name, last_export_position)` (never resets to `null`), and schedules all 3 routines automatically (`ReconcileTerminals`, `AuditAccountingLag` auditing `CAPTURED` reservations vs balanced 2-leg `CAPTURE` journals, and dry-run `AuditOrphanHolds`).

---

### AD-8: Lightweight Internal gRPC Security & Gateway Isolation (`Decisions 4 & 5`)

#### Per-RPC Internal gRPC Authorization Matrix (`packages/runtime/grpc.ts`)

Each service injects `x-service-id` and `x-service-token` metadata on outbound gRPC calls (validated via `timingSafeEqual` against configured per-caller secrets or `INTERNAL_GRPC_SHARED_SECRET` + allowlisted caller IDs). Zero PKI/mTLS overhead in local dev.

| Target gRPC Service        | RPC Method                                                                           | Allowed `x-service-id` Callers                                            | Notes                                                        |
| -------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **`verification-service`** | `CreateChallenge`, `VerifyChallenge`                                                 | `payment-service`                                                         | Strictly blocks arbitrary callers                            |
| **`verification-service`** | `ClaimOtpDelivery`                                                                   | **`notification-service` ONLY**                                           | Paired with `AND claimed_at IS NULL` + ciphertext scrub      |
| **`account-service`**      | `GetWallet`                                                                          | `payment-service`, `history-projection-service`, `reconciliation-service` | Read-only                                                    |
| **`account-service`**      | `GetReservation`, `ListActiveReservationsOlderThan`, `ListCapturedReservationsSince` | `reconciliation-service`, `history-projection-service`                    | Read-only discovery/audit                                    |
| **`account-service`**      | `ReserveFunds`, `CaptureReservation`, `ReleaseReservation`                           | **Removed or disabled for normal flow** (Kafka-only!)                     | Eliminates unauthenticated direct debit/release RPC surface! |
| **`ledger-service`**       | `GetJournal`                                                                         | `reconciliation-service`, `history-projection-service`                    | Read-only                                                    |
| **`ledger-service`**       | `PostCaptureJournal`                                                                 | **Removed or disabled for normal flow** (Kafka-only!)                     | Eliminates direct ledger forgery RPC surface!                |
| **`payment-service`**      | `GetPayment`, `GetPaymentTimeline`, `GetPayerWatermark`, `ListPaymentsByPayer`       | `history-projection-service`, `reconciliation-service`                    | Read-only fallback/audit                                     |
| **`payment-service`**      | `RecoverPaymentOutcome`, `RequestSafeHoldResolution`, `RedriveStalledSaga`           | **`reconciliation-service` ONLY**                                         | Saga-fenced authoritative recovery                           |

**Local-Development vs. Real Production Security Boundary:**

- _Local Dev Baseline (implemented here):_ Docker `internal: true` networks (`banking-data`, `banking-read-data`, `messaging`, `internal-grpc`), loopback-bound admin gateway `127.0.0.1:8081`, per-RPC token + caller-ID allowlist interceptor, fail-closed `AdminAuthGuard`, no hardcoded secret defaults, and **elimination of direct financial-mutation gRPC RPCs** (Kafka-only for Reserve/Capture/Release/PostJournal).
- _Additional Requirements for Real Production Deployment (documented in runbook, out of local-dev scope):_ Transport TLS/mTLS (via service mesh such as Istio/Linkerd or Envoy sidecars rather than custom Node.js cert rotation), Kafka SASL/SCRAM + TLS + per-service topic ACLs, PostgreSQL `sslmode=verify-full` + non-owner runtime DB roles (migrations run in init job), MongoDB `--auth` + TLS + keyfile, secret manager (Vault/KMS) with key rotation, and WAF/rate-limiting + corporate VPN/IP-allowlist in front of `:8081`.

---

## 3. Exact Scoped Guarantees & Atomic Cutover Pairs

| Layer                           | Scoped Guarantee After Remediation                         | Conditions & Boundaries                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local Persistence**           | Strict ACID (serializable per locked aggregate)            | Prisma `$transaction` + canonical `FOR UPDATE` order + PG constraints/triggers                                                                          |
| **Outbox -> Kafka**             | At-least-once, strictly per-key ordered                    | Dedicated leader `pg.Client` advisory lock + per-key backoff guard + idempotent Kafka producer                                                          |
| **Participant Commands**        | Effectively-once state mutation                            | Atomic `consumer_inbox(payload_hash, reply_envelope)` + domain mutation + outbox reply + manual Kafka offset commit                                     |
| **OTP Verification -> Payment** | Durable at-least-once handoff, effectively-once activation | Sync gRPC fast path + async `banking.verification.events.v1` recovery converging on idempotent `ActivateVerifiedPayment`                                |
| **University Settlement**       | Effectively-once per `obligation_id`                       | `tuition_db` `settlements(obligation_id UNIQUE)` + `BEFORE INSERT/UPDATE/DELETE` immutability + Banking immutable `request_envelope` & `/closure` proof |
| **Email Delivery**              | At-least-once SMTP (never corrupts financial state)        | 3-phase execution (TX 1 lease -> external I/O -> TX 2 status + outbox)                                                                                  |
| **MongoDB & SSE**               | Eventual consistency + Read-Your-Writes fallback           | Monotonic `payment_db.payer_watermarks` strictly for `PAYMENT_EVENTS`; fallback to PG gRPC when `mongoWatermark < paymentWatermark`                     |

### Mandatory Atomic Cutover Units

1. **Phase 0 Config + Compose + Gateway Split:** Removing hardcoded defaults in `config.ts`, interpolating `.env` in `compose.microservices.yaml`, and splitting `:8080`/`:8081` in `nginx.conf` ship together.
2. **Phase 1 `VerifyChallenge` + `VerifyOtpHandler`:** Passing `verify_idempotency_key` + verifying `codeHash` in `verification-service` ships atomically with `VerifyOtpHandler` persisting failed attempts.
3. **Phase 2 Producer Contracts + Strict Zod Consumers + Cached-Reply Inbox + `active_command_id`:** Producer microsecond timestamps (`A3`) deploy before or atomically with strict Zod validation on Kafka consumers (`A1`).
4. **Phase 4 Nginx Method-Aware `/api/v1/payments` + `payment-service` DTOs + `apps/web`:** Deploy together so Web SPA never breaks mid-rollout.
5. **Phase 5 Legacy Removal (`WS-11`):** Execute ONLY after all preservation checklist items (microservices rebuilder, `seed-local.mjs`, diagram validators, real-infra E2E/chaos suites) are green.
