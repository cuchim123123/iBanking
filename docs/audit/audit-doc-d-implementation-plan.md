# Document D: Comprehensive Implementation Plan (Finalized)

**Audit Navigation:** [Doc A: Architecture](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-a-architecture-and-workflows.md) | [Doc B: Verified Findings Register](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-b-verified-findings-register.md) | [Doc C: Remediation Architecture](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-c-remediation-architecture.md) | **Doc D: Implementation Plan** | [Doc E: Verification & Fault-Injection Plan](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-e-verification-and-fault-injection-plan.md) | [Doc F: Executive Assessment](file:///C:/Users/ProTech247/.gemini/antigravity/brain/77784fca-7732-419f-bdb4-d70ff075e7f8/audit-doc-f-executive-assessment.md)

---

## 1. Finalized Execution Roadmap & Dependency Architecture

The plan is organized into **6 executable phases (Phase 0 -> Phase 5)** and **11 cohesive end-to-end workstreams (`WS-1` through `WS-11`)**. Prisma ORM adoption is integrated incrementally into each service's remediation workstream (avoiding a risky big-bang ORM rewrite), immediately dangerous financial/security defects are mitigated up front in **Phase 0**, async Kafka verification recovery is sequenced strictly **after** Kafka consumer reliability (`WS-4`), and legacy monolith removal (`WS-11`) runs only after all parity & preservation gates pass.

```mermaid
flowchart LR
    P0["Phase 0 (WS-1): Emergency Safety Guardrails, Migrations, Health & :8080/:8081 Gateway Split"]
    P1A["Phase 1A (WS-2): Account & Ledger Correctness + Prisma Wave 1"]
    P1B["Phase 1B (WS-3): Payment OCC, Idempotency, Sync OTP + Prisma Wave 2"]
    P2["Phase 2 (WS-4 + WS-5): Reliable Kafka/Outbox/Inbox + Saga Fencing & Async B2 Recovery"]
    P3["Phase 3 (WS-6 -> WS-7): Unified University ACL + Reconciliation Prisma & Fenced Repair"]
    P4A["Phase 4A (WS-8): Notification 3-Phase TX, Outbox + Prisma Wave 4"]
    P4B["Phase 4B (WS-9): Payment Watermarks, Banking-Only Mongo Projection, SSE & Web Contracts"]
    P5["Phase 5 (WS-10 -> WS-11): Lightweight gRPC Auth, Boundary Fitness & Legacy Monolith Removal"]

    P0 --> P1A
    P0 --> P1B
    P1A --> P2
    P1B --> P2
    P2 --> P3
    P3 --> P4A
    P3 --> P4B
    P4A --> P5
    P4B --> P5
```

### Parallelization & Serialization Matrix

- **Serialized Gate 0 (`WS-1`):** Lands first — stops live financial/security bleeding (`autoRelease = false`, missing-reservation `NOT_FOUND`, `ClaimOtpDelivery` single-claim, no secret defaults, `:8080`/`:8081` gateway split) and establishes `runSqlMigrations()` + real health probes.
- **Parallel Track 1 (`WS-2` || `WS-3`):** Disjoint service boundaries (`account-service` + `ledger-service` vs. `verification-service` + `payment-service` initiation/sync-verify). Both adopt Prisma incrementally.
- **Atomic Gate 2 (`WS-4` + `WS-5`):** Kafka reliability (`A1`/`A3`/`A4`/`A6`) MUST be in place before enabling strict Zod consumers, Saga `active_command_id` fencing (`A2`/`A5`), and the async `banking.verification.events.v1` B2 recovery consumer.
- **Serialized Track 3 (`WS-6` -> `WS-7`):** `WS-6` establishes `ApplyUniversityOutcomeUseCase` and `RequestSafeHoldResolutionUseCase` in `payment-service` that `WS-7` (`reconciliation-service`) invokes.
- **Parallel Track 4 (`WS-8` || `WS-9`):** `notification-service` (`WS-8`, Prisma Wave 4 + `banking.email.delivery-recorded.v1`) and `history-projection-service` + `web` + `nginx.conf` (`WS-9`) can execute in parallel once the `banking.email.delivery-recorded.v1` contract is fixed in `@ibanking/contracts`.
- **Serialized Gate 5 (`WS-10` -> `WS-11`):** Lock down internal gRPC auth + Architecture Fitness tests across all 9 active services (`WS-10`), then complete preservation checks and remove legacy `apps/banking` + `compose.yaml` (`WS-11`).

---

## 2. Workstream-by-Workstream Engineering Specifications

### Phase 0 — Immediate Safety Guardrails, Migration Foundation & Gateway Isolation

#### WS-1: Emergency Mitigations, Versioned Migrations, Health Probes & `:8080`/`:8081` Gateway Split

- **Objective & Scope:** Immediately neutralize dangerous production/financial footguns, standardize `runSqlMigrations()` + `createPgPool()` + real `/health/*` probes + `ApiErrorFilter`, fix double-bootstrapped runners, and isolate Admin/Reconciliation onto internal `:8081`.
- **Issues Addressed:** `F-16 (G2)`, `F-31 (G3 critical subset)`, `F-12 (immediate safety brake)`, `F-30 (ClaimOtpDelivery immediate guard)`, `NEW-02`, `NEW-03`, `NEW-05 (SSE_ENABLED crash)`, `NEW-08 (student TUITION_BASE_URL)`, `NEW-10 (duplicate account migration)`.
- **Affected Files / Modules:**
  - `packages/runtime/{config.ts,health.controller.ts,postgres.ts}`
  - `apps/{account,payment,ledger,verification,notification,history-projection,reconciliation}-service/src/main.ts` & `*.module.ts`
  - `apps/account-service/src/account/presentation/grpc/account-grpc.controller.ts`
  - `apps/account-service/src/account/application/commands/create-customer-account/create-customer-account.handler.ts`
  - `apps/account-service/src/account/presentation/http/customer-admin.controller.ts`
  - `apps/verification-service/src/verification/application/commands/claim-otp-delivery.handler.ts` & `postgres-otp-delivery-payload.adapter.ts`
  - `apps/reconciliation-service/src/reconciliation/application/commands/audit-orphan-holds/{audit-orphan-holds.command.ts,audit-orphan-holds.handler.ts}` & `reconciliation.controller.ts`
  - `apps/account-service/migrations/0001_init_account.sql` (consolidate duplicate -> canonical `apps/account-service/migrations/` for ALL 6 services)
  - `apps/ledger-service/src/ledger/infrastructure/persistence/migrations/0001_init_ledger.sql`
  - `docker/gateway/nginx.conf`, `compose.microservices.yaml`, `.env.example`, `Dockerfile`
- **Implementation Tasks (Dependency Order):**
  1. **Immediate Financial & Security Brakes:**
     - `AuditOrphanHoldsCommand` & `ReconciliationController`: flip `autoRelease` default to `false` AND temporarily disable direct `accountClient.releaseReservation()` (return `501` / dry-run alert until `WS-7` wires Saga-fenced resolution). Add strict `ZodValidationPipe` schemas to all 7 `ReconciliationController` endpoints (bounded `limit: 1..200`, strict boolean `autoRelease`, UUID `paymentIds: max 100`).
     - `AccountGrpcController.getReservation` & `getWallet`: return `grpc.status.NOT_FOUND` when missing (`NEW-02`); map errors without leaking raw SQL messages.
     - `ClaimOtpDeliveryHandler` & `PostgresOtpDeliveryPayloadAdapter`: reject `LOCKED` challenges, add `AND claimed_at IS NULL` to `UPDATE otp_delivery_payloads`, and lowercase `paymentId` for AES-GCM AAD.
     - `CreateCustomerAccountHandler`: remove `'DefaultPassword123!'` fallback (require non-empty password via Zod); gate `DELETE /api/admin/v1/accounts` behind `NODE_ENV !== 'production'`.
  2. **Secrets & Config Hardening (`packages/runtime/config.ts`):**
     - Remove all hardcoded secret `.default(...)` values (`JWT_SECRET`, `OTP_HMAC_KEY`, `PAYMENT_IDEMPOTENCY_HMAC_KEY`, `ADMIN_API_TOKEN`, `BANK_PARTNER_TOKEN`, `DATABASE_URL`). Require `min(32)` for signing/HMAC secrets; keep `ADMIN_API_TOKEN` optional (restoring `AdminAuthGuard`'s fail-closed `403`).
     - Fix `historyProjectionSchema.SSE_ENABLED` with string-to-boolean preprocessor; add `OTP_ATTEMPT_LIMIT` to `verificationSchema` and `OTP_ISSUANCE_WINDOW_SECONDS` to `paymentSchema`; raise `SAGA_LEASE_SECONDS` default to `30`; unify `PORT`/`HTTP_PORT`.
  3. **Gateway Isolation (`Decision 5`) & Compose Alignment:**
     - Split `docker/gateway/nginx.conf` into **two `server` blocks**:
       - `listen 80` (host `:8080` public customer edge): serves customer SPA (`/` — explicitly returning `404` for `/admin.html`, `/durability.html`, `/api/admin/*`, `/api/v1/reconciliation*`), `/api/v1/auth/*`, `/api/v1/me`, `/api/v1/wallet`, `/api/v1/students/*`, `/api/v1/payments*`, `/api/v1/events/stream`, plus `client_max_body_size 1m`, `X-Request-ID`, and security headers.
       - `listen 8081` (host **`127.0.0.1:8081`** loopback-only internal ops gateway): serves `/admin.html` + static assets from `web_upstream`, `/api/admin/v1/accounts*` -> `account_upstream`, and `/api/v1/reconciliation*` -> `reconciliation_upstream` (removing dead `/api/admin/v1/customers` and `/api/admin/v1/reconciliation` routes).
     - Update `compose.microservices.yaml`: interpolate secrets & `PARTNER_BANK_ID` from `.env` (fixing `reconciliation-service` 403 `NEW-03`), add `TUITION_BASE_URL: http://tuition:3102` to `student`, publish `127.0.0.1:8081:8081` on `gateway`, stop publishing raw backend ports (`3101`, `3105`, `3106`, `3107`) on host unless in a separate dev override, add `internal: true` to `banking-data`, `banking-read-data`, `messaging`, `internal-grpc`, remove `|| exit 0` from `x-service-health`, attach real healthchecks, and use `condition: service_healthy`.
  4. **Safe Migrations, Pools, Health Probes & Lifecycle:**
     - Standardize all 6 PG microservices on `createPgPool()` (for migration runner) + `runSqlMigrations(pool, migrationsDir)` (`schema_migrations` + `pg_advisory_xact_lock`). Consolidate `account-service`'s duplicate migration into one canonical directory; wrap `0001_init_ledger.sql` trigger creation in `IF NOT EXISTS` (no `DROP TRIGGER` on restart!).
     - Remove duplicate manual `onApplicationBootstrap()` calls in `notification-service/src/main.ts:45` and `history-projection-service/src/main.ts:25,32`; remove racing `process.on('SIGINT'/'SIGTERM')` handlers where `app.enableShutdownHooks()` is active; fix `ledger-service` `stop()` leak; register global `ApiErrorFilter` and `keepAliveTimeout = 65_000` on all 4 HTTP microservices.
     - Register `/health/live` and `/health/ready` (checking PG, Kafka `isHealthy()`, Mongo) on all 7 microservices (lightweight HTTP health listener on ports `3108`/`3109`/`3110` for `verification`, `ledger`, `notification`).
- **Atomic Delivery Unit:** Tasks 2 + 3 (`config.ts`, `.env.example`, `compose.microservices.yaml`, `nginx.conf`) MUST ship together.
- **Acceptance Criteria:**
  - `GET http://127.0.0.1:8080/api/admin/v1/accounts`, `/api/v1/reconciliation/status`, and `/admin.html` all return `404`.
  - `GET http://127.0.0.1:8081/admin.html` loads cleanly; `/api/admin/v1/accounts` & `/api/v1/reconciliation/status` return `401` without token, `403` when `ADMIN_API_TOKEN` unset, and `200` with valid token.
  - All 7 microservices pass `/health/ready` (`200` when healthy, `503` when DB/Kafka/Mongo down); concurrent startup runs `0001_*` once without dropping `trg_verify_journal_balanced`.

---

### Phase 1 — Financial State Integrity & Core Initiation/OTP Hardening (Parallelizable: `WS-2` || `WS-3`)

#### WS-2: Account & Ledger Correctness + Prisma Standardization (Wave 1)

- **Objective & Scope:** Migrate `account-service` and `ledger-service` to Prisma ORM (preserving PostgreSQL locks/triggers via parameterized `$queryRaw`), enforce `INV-001` & `INV-003` under all concurrency patterns, and fix `C2`/`C3`/`C4`/`C5`.
- **Issues Addressed:** `F-08 (C2)`, `F-09 (C3)`, `F-24 (C4)`, `F-25 (C5 partial)`, `NEW-06 (Login timing oracle)`, `NEW-10 (dead LedgerModule)`.
- **Affected Files / Modules:**
  - `apps/account-service/prisma/schema.prisma` (new -> `@prisma/client-account`) & `migrations/0002_financial_constraints_and_versions.sql` (new)
  - `apps/account-service/src/account/infrastructure/persistence/{prisma.service.ts,prisma-account.unit-of-work.ts,prisma-*.repository.ts}`
  - `apps/account-service/src/account/application/commands/{reserve-funds,capture-reservation,release-reservation,update-customer-account,login}/*.ts`
  - `apps/ledger-service/prisma/schema.prisma` (new -> `@prisma/client-ledger`) & `migrations/0002_immutability_and_balance_trigger.sql` (new)
  - `apps/ledger-service/src/ledger/infrastructure/persistence/{prisma.service.ts,prisma-ledger.unit-of-work.ts,prisma-*.repository.ts}`
  - `apps/ledger-service/src/ledger/domain/entities/journal.entity.ts` & `post-capture-journal.handler.ts`
  - `apps/ledger-service/src/{main.ts,ledger/ledger.module.ts}` (wire NestJS DI cleanly; eliminate manual wiring drift)
  - `packages/contracts/proto/ibanking/account/v1/account_service.proto`, `package.json` (`prisma:generate`), `Dockerfile`
- **Implementation Tasks (Dependency Order):**
  1. Write `account_db` `0002_*.sql` (`customers.version`, `accounts.version`, `ON DELETE RESTRICT` replacing `CASCADE`, `fund_reservations` `CHECK ((status = 'ACTIVE') = (resolved_at IS NULL))` + partial `(expires_at) WHERE status = 'ACTIVE'`, `account_operations` `CHECK (amount_vnd > 0)` + `INDEX (payment_id)`, drop redundant `idx_accounts_customer_id`) and `apps/account-service/prisma/schema.prisma`. Implement `PrismaService` (`buildPrismaClientOptions`) + transaction-scoped `PrismaAccountUnitOfWork` (`prisma.$transaction`) + Prisma repositories (retaining `$queryRaw` ONLY for `FOR UPDATE`, `clock_timestamp()`, and conditional balance update).
  2. Enforce **canonical lock order (`accounts` -> `fund_reservations`)** across `ReserveFunds`, `CaptureReservation`, `ReleaseReservation`, and `UpdateCustomerAccount`:
     - `ReserveFundsHandler`: reject `amount <= 0n`; lock `accounts FOR UPDATE`, then check `fund_reservations FOR UPDATE`; return `ALREADY_RESERVED` ONLY if `status === 'ACTIVE' && accountId matches && amountVnd matches`; return typed `ALREADY_CAPTURED`, `ALREADY_RELEASED`, or `CONFLICT` otherwise.
     - `CaptureReservationHandler`: reject `requestedAmount <= 0n`; return typed `AMOUNT_MISMATCH` instead of throwing raw Error.
     - `UpdateCustomerAccountHandler`: lock `accounts FOR UPDATE`, execute targeted `UPDATE accounts SET posted_balance_vnd = $2, version = version + 1 WHERE id = $1 AND $2 >= reserved_vnd` (never touching `reserved_vnd`!), and record `account_operations` (`CREDIT`/`DEBIT`).
     - `LoginHandler`: `.trim()` username and execute dummy `hasher.verifyPassword` when `!customer`.
  3. Write `ledger_db` `0002_*.sql` (`verify_journal_balanced()` on `INSERT OR UPDATE OR DELETE` verifying `OLD.journal_id` & `NEW.journal_id` for `sum = 0 AND count >= 2`; `BEFORE UPDATE OR DELETE` immutability triggers on `journals` & `journal_entries`; `ON DELETE RESTRICT`; `INDEX journal_entries(account_id, occurred_at)`; drop redundant `idx_journals_payment_id`) and `apps/ledger-service/prisma/schema.prisma`. Wire `LedgerModule` in `apps/ledger-service/src/main.ts` with `PrismaService` + transaction-scoped `PrismaLedgerUnitOfWork`.
  4. Fix `Journal.isBalanced()` (`entries.length >= 2 && sum === 0n`) and `PrismaJournalRepository.save` + `PostCaptureJournalHandler`: `INSERT INTO journals ... ON CONFLICT (payment_id) DO NOTHING RETURNING id`; if 0 rows, reload existing journal + entries and assert exact match on `operation`, `payerAccountId`, `amountVnd` (throw `JournalConflictError` on mismatch; remove `ON CONFLICT DO NOTHING` on `journal_entries`).
  5. Add `@prisma/client-account` and `@prisma/client-ledger` generation to `package.json:prisma:generate` and `Dockerfile`.
- **Acceptance Criteria:** Real-PG concurrency tests pass with zero lost `reserved_vnd` under concurrent admin updates, zero `23503` on 5 concurrent `PostCaptureJournal` calls, zero false `ALREADY_RESERVED` on `RELEASED`/`CAPTURED`, and PG triggers reject `DELETE`/`UPDATE`/0-entry journals.

---

#### WS-3: Payment OCC, Payment-First Initiation, Idempotency & Synchronous OTP Hardening + Prisma (Wave 2)

- **Objective & Scope:** Migrate `verification-service` and `payment-service` to Prisma ORM, enforce `Payment` OCC (`C1`), fix two-phase idempotency (`B6`), Payment-first initiation (`B1`/`B7`), OTP replay/collision/DB-clock hardening (`B3`/`B5`/`NEW-07`), and gRPC error taxonomy (`B4`). _(Async Kafka B2 recovery consumer is wired in Phase 2 `WS-5` once Kafka reliability `WS-4` is live!)_
- **Issues Addressed:** `F-06 (B6)`, `F-07 (C1)`, `F-18 (B1)`, `F-19 (B2 sync/outbox prep)`, `F-20 (B3)`, `F-21 (B4)`, `F-22 (B5)`, `F-23 (B7)`, `NEW-06 (studentId binding)`, `NEW-07 (DB clock & AAD)`.
- **Affected Files / Modules:**
  - `apps/verification-service/prisma/schema.prisma` (new -> `@prisma/client-verification`) & `migrations/0002_otp_replay_outbox_and_scrub.sql` (new)
  - `apps/verification-service/src/{main.ts,verification/verification.module.ts}` (wire NestJS DI cleanly) + `domain/`, `application/commands/`, `infrastructure/persistence/` + new `otp-expiry-sweeper.runner.ts`
  - `apps/payment-service/prisma/schema.prisma` (new -> `@prisma/client-payment`) & `migrations/0002_operations_occ_saga_watermarks_outbox.sql` (new)
  - `apps/payment-service/src/payment/domain/payment.entity.ts`
  - `apps/payment-service/src/payment/application/commands/{initiate-payment,verify-otp}/*.ts` & new `pending-otp-sweeper.runner.ts`
  - `apps/payment-service/src/payment/infrastructure/persistence/{prisma.service.ts,prisma-payment.unit-of-work.ts,prisma-*.repository.ts}`
  - `apps/payment-service/src/payment/infrastructure/clients/{grpc-verification,grpc-account,http-university}-client.adapter.ts`
  - `packages/contracts/proto/ibanking/verification/v1/verification_service.proto`
- **Implementation Tasks (Dependency Order):**
  1. Write `verification_db` `0002_*.sql` (`otp_verifications.verify_idempotency_key text`, nullable `otp_delivery_payloads.encrypted_otp`, `otp_outbox_events` `published_at`/`relay_attempts`/`next_attempt_at`/`quarantined_at`/`last_error`, partial `INDEX otp_challenges(expires_at) WHERE status = 'ACTIVE'`) and `apps/verification-service/prisma/schema.prisma`. Wire `VerificationModule` + `PrismaService` + transaction-scoped `PrismaVerificationUnitOfWork`.
  2. Harden `verification-service` handlers:
     - `CreateChallengeHandler`: idempotent on `payment_id`; CSPRNG `000000..999999`; bounded 8-attempt collision retry reclaiming expired `ACTIVE` rows (`expires_at <= clock_timestamp()`); DB `clock_timestamp()` TTL; lowercase `paymentId` AAD.
     - `VerifyChallengeHandler`: DB `clock_timestamp()` expiry; configurable `OTP_ATTEMPT_LIMIT`; on `otp_verifications` hit return `SUCCESS` ONLY when `timingSafeEqual(candidateFingerprint, prev.codeHash) && prev.verifyIdempotencyKey === cmd.verifyIdempotencyKey` (else `ALREADY_CONSUMED` — closing `B3`); on `SUCCESS` scrub `encrypted_otp = NULL` and append `banking.verification.otp-verified.v1` (with `verifyIdempotencyKey`) to `otp_outbox_events` (`banking.verification.events.v1`); on `EXPIRED`/`LOCKED` scrub `encrypted_otp = NULL` and append `banking.verification.otp-failed.v1`.
     - Add `OtpExpirySweeper` marking expired `ACTIVE` rows `EXPIRED` and scrubbing `encrypted_otp`.
  3. Write `payment_db` `0002_*.sql` (`payments` `otp_expires_at`, partial unique `uq_payments_succeeded_obligation`, `BEFORE UPDATE` immutability trigger on `SUCCEEDED`, `INDEX (payer_id, created_at DESC)`; `payment_operations` `status ('IN_PROGRESS'|'COMPLETED')`, `payment_id`, `lease_until`; `payment_sagas` `active_command_id`, `command_dispatched_at`, status check expanded to `'AWAITING_OTP'`, `'STALLED'`; `payment_outbox_events` `published_at`/`relay_attempts`/`next_attempt_at`/`quarantined_at`/`last_error` + drop silent duplicate `UNIQUE` constraint; `consumer_inbox` `payload_hash`/`reply_envelope`; `university_inbox` `evidence_hash`; create `payer_watermarks`) and `apps/payment-service/prisma/schema.prisma`. Implement `PrismaService` + transaction-scoped `PrismaPaymentUnitOfWork` + Prisma repositories.
  4. Harden `Payment` entity (`_persistedVersion`, `createdAt`/`completedAt`/`dispatchPermittedAt`/`otpExpiresAt`, strict `markFailed`/`markSucceeded`) and `PrismaPaymentRepository.update()` (`WHERE id = $1 AND version = $expectedVersion` -> `OptimisticConcurrencyError`).
  5. Refactor `InitiatePaymentHandler` (Payment-first TX 1 with per-payer advisory lock + leased two-phase `payment_operations` + `studentId === obligation.studentId` check + `payments(PENDING_OTP)` + `payment_sagas(AWAITING_OTP)` + `banking.payment.initiated.v1` with student/tuition snapshot -> idempotent `CreateChallenge` with 3s deadline -> TX 2 `payment_operations(COMPLETED)`). Add `PendingOtpSweeper`.
  6. Refactor `VerifyOtpHandler`: leased two-phase `payment_operations('VERIFY')`; 3s gRPC deadline; map gRPC infra failures (`getWallet`, `createChallenge`, `verifyChallenge`) to `503 DEPENDENCY_UNAVAILABLE` with logging; return `409 PAYMENT_ALREADY_FINALIZED` on new key when `status !== 'PENDING_OTP'`; extract shared idempotent `ActivateVerifiedPayment(paymentId, payerId, key, repos)` handling both fresh `PENDING_OTP` and already-activated `PROCESSING`+ cleanly; persist failed `VERIFY` attempts (`INVALID_CODE`, `EXPIRED`, `LOCKED`) in `payment_operations`; on `EXPIRED`/`LOCKED` terminate `payments` + `payment_sagas` + emit event atomically; replace unleased `orchestrator.executeStep` with `paymentSagaRunner.wakeUp()`.
  7. Update `package.json:prisma:generate` and `Dockerfile` for `@prisma/client-verification` and `@prisma/client-payment`.
- **Atomic Delivery Unit:** `VerifyChallengeHandler` (`verify_idempotency_key` + `codeHash`) + `VerifyOtpHandler` MUST deploy together.
- **Acceptance Criteria:** Real-PG concurrency tests prove 0 duplicate payments on 5 parallel same-key `INITIATE` requests, 0 `(fingerprint, response)` corruption on conflicting bodies, issuance limit strictly enforced under burst, `VerifyChallenge` with `000000` after `SUCCESS` returns `ALREADY_CONSUMED`, expired `ACTIVE` OTP slot reclaimed cleanly, and stale `Payment` update throws `OptimisticConcurrencyError`.

---

### Phase 2 — Durable Messaging, Cached-Reply Inbox, Saga Fencing & Async OTP Recovery (Atomic Cutover: `WS-4` + `WS-5`)

#### WS-4: Shared Transactional Kafka Consumer, Leader-Locked Outbox Relay, Cached-Reply Inbox & Strict Contracts

- **Objective & Scope:** Guarantee zero swallowed Kafka exceptions (`A1`), valid Zod-enforced microsecond contracts (`A3`), true cached-reply inbox deduplication (`A4`), and lock-free ordered outbox publishing (`A6`).
- **Issues Addressed:** `F-01 (A1)`, `F-03 (A4)`, `F-05 (A6)`, `F-17 (A3)`.
- **Affected Files / Modules:**
  - `packages/runtime/{kafka-consumer.runner.ts (new),outbox-relay.ts,kafka.ts}`
  - `packages/contracts/saga-commands.ts` & `packages/contracts/events.ts` (`banking.verification.events.v1`, `banking.saga.dlq.v1`, `banking.account.events.v1`)
  - `apps/{account,ledger,payment}-service/src/*/application/commands/process-*-command|reply/*.ts` (new Application handlers; consumers become thin adapters!)
  - `apps/{account,ledger,payment}-service/src/*/infrastructure/messaging/*-kafka.runner.ts`
  - `apps/{account,ledger}-service/migrations/0002_*` (include `consumer_inbox` `payload_hash`/`reply_envelope` + `*_outbox_events` `published_at`/`relay_attempts`/`next_attempt_at`/`quarantined_at`/`last_error`)
  - `debezium/init-kafka-and-connect.mjs` (rename/copy to `docker/kafka/init-topics.mjs` and register new topics)
- **Implementation Tasks:**
  1. Fix all producer timestamps (`formatUtcMicrosecondIso`), symbolic Account reply codes, `postJournalReplyPayloadSchema`, and discriminated-union Zod schemas in `packages/contracts/saga-commands.ts`.
  2. Refactor `TransactionalOutboxRelay`: delete runtime `ALTER TABLE ensureSchema()`, validate `tableName` against explicit allowlist, maintain 1 dedicated `pg.Client` (outside Prisma pool) holding `pg_try_advisory_lock(hashtext('outbox-relay:' || tableName))`, execute TX 1 read with per-key backoff guard (`NOT EXISTS` earlier delayed row on same `(topic, partition_key)`), publish per topic outside TX via `idempotent: true, allowAutoTopicCreation: false`, mark published rows in TX 2, back off/quarantine failures, and `async stop()` draining active batch cleanly.
  3. Move command/reply transaction orchestration out of Presentation consumers into Application handlers using Prisma transaction-scoped UoW + `consumer_inbox(payload_hash, reply_envelope)`: duplicate `event_id` verifies `payload_hash` (else `InboxPayloadConflictError` -> DLQ) and replays stored `reply_envelope` verbatim without re-running domain handlers.
  4. Replace copy-pasted saga Kafka runners with shared `TransactionalKafkaConsumer` (`autoCommit: false`, `fromBeginning: true`, `allowAutoTopicCreation: false`, `metadataMaxAge: 5000`, strict Zod -> `banking.saga.dlq.v1` + commit, transient-DB retry + `heartbeat()`, manual `commitOffsets`, startup connect retry + `isHealthy()` for `/health/ready`).

#### WS-5: Saga Fencing, `active_command_id`, Single-Path Orchestration & Race-Safe Async B2 Verification Recovery

- **Objective & Scope:** Persist `active_command_id` (`A2`), eliminate lease impersonation & 0ms triple-command storms (`A5`), retire legacy synchronous gRPC Saga branches, and wire race-safe async `banking.verification.events.v1` recovery (`B2`).
- **Issues Addressed:** `F-02 (A2)`, `F-04 (A5)`, `F-19 (B2 durable async recovery)`.
- **Affected Files / Modules:**
  - `apps/payment-service/src/payment/domain/payment-saga.entity.ts`
  - `apps/payment-service/src/payment/infrastructure/persistence/prisma-payment-saga.repository.ts`
  - `apps/payment-service/src/payment/application/saga/{payment-saga.orchestrator.ts,payment-saga.runner.ts,university-dispatch.runner.ts,saga-command.dispatcher.ts}`
  - `apps/payment-service/src/payment/application/commands/activate-verified-payment/activate-verified-payment.handler.ts` (shared sync+async use case)
  - `apps/payment-service/src/payment/presentation/messaging/{payment-saga-reply.consumer.ts,verification-event.consumer.ts (new)}`
- **Implementation Tasks:**
  1. Persist `active_command_id` & `command_dispatched_at` on `PaymentSaga` BEFORE/WITH outbox command append (allocated inside `transitionTo('AWAITING_*_REPLY')` / `markCompensating`; pure `SagaCommandDispatcher` never mutates `saga`); remove `_heldClaimToken` impersonation (workers pass their own `this.claimToken`; reply/callback/verification handlers lock `payments` -> `payment_sagas FOR UPDATE` and bump `version`); increment in-memory `saga._version` on successful update.
  2. Eliminate 0ms triple-command storm: every dispatch lands directly in `AWAITING_*_REPLY` with `next_attempt_at = now + COMMAND_TIMEOUT_MS` (15s); `stepRetry*` reuses persisted `active_command_id`, applies exponential backoff + jitter, releases lease, and updates DB; catch `StaleWorkerError` cleanly in BOTH `UniversityDispatchRunner` and `PaymentSagaOrchestrator`; enforce `SAGA_MAX_ATTEMPTS -> STALLED` (capped 60s PONR forward backoff); delete unleased `executeStep()` and all legacy synchronous gRPC Reserve/Capture/Release/PostJournal branches; fix `PaymentSagaRunner` `setTimeout` leak on `wakeUp()`.
  3. Enforce `reply.commandId === saga.activeCommandId` unconditionally in `ProcessSagaReplyHandler`; roll back `consumer_inbox` (quarantine/throw) on `!payment` or unknown `replyType`.
  4. Wire `VerificationEventConsumer` on `TransactionalKafkaConsumer` subscribing to `banking.verification.events.v1`, delegating `banking.verification.otp-verified.v1` and `banking.verification.otp-failed.v1` to `ActivateVerifiedPaymentHandler` (guaranteeing race-safe convergence with sync `VerifyOtpHandler` TX 2 and zero duplicate `banking.payment.otp-verified.v1` events!).
- **Atomic Delivery Unit:** `WS-4` Task 1 (producer timestamps/schemas) + `WS-4` Task 4 (strict Zod consumers) + `WS-5` MUST deploy together.
- **Acceptance Criteria:** Happy path dispatches **exact count 1** command per step; PG error inside consumer retries without advancing offset; redelivered failed `ReserveFunds` after balance top-up leaves `reserved_vnd === 0`; simulated sync/async OTP verification race produces zero HTTP 500s, 1 `PROCESSING` transition, and 1 `otp-verified.v1` event; simulated gRPC drop recovers automatically via Kafka in <3s.

---

### Phase 3 — University Settlement Hardening & Authoritative Reconciliation (`WS-6` -> `WS-7`)

#### WS-6: Unified University ACL, Safe Callback/Closure, Obligation Guards & Tuition Delete Protection

- **Objective & Scope:** Eliminate all 3 ACL bypasses (`D5`), transient revalidation failure (`D1`), callback inbox poisoning (`D2`), false fund release on `409 IDEMPOTENCY_CONFLICT` / ignored `ACCEPTED` on `closure` (`D3`), stale obligation-guard leaks (`D4`), and Tuition admin delete hazards (`NEW-08`) — keeping University strictly simple & REST-only (`Decision 3`).
- **Issues Addressed:** `F-10 (D2)`, `F-11 (D3)`, `F-26 (D1)`, `F-27 (D4)`, `F-28 (D5)`, `NEW-08`.
- **Affected Files / Modules:**
  - `apps/payment-service/src/payment/application/ports/university-gateway.port.ts` (moved from `infrastructure/acl/`)
  - `apps/payment-service/src/payment/application/queries/lookup-tuition.handler.ts` (new) & `presentation/http/tuition-lookup.controller.ts`
  - `apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.use-case.ts` (new unified use case for webhook + dispatch + reconciliation!)
  - `apps/payment-service/src/payment/application/commands/receive-university-outcome/receive-university-outcome.handler.ts`
  - `apps/payment-service/src/payment/application/saga/{payment-saga.orchestrator.ts,university-dispatch.runner.ts}`
  - `apps/payment-service/src/payment/infrastructure/acl/university/adapters/http-university-gateway.adapter.ts` & `http-university-client.adapter.ts`
  - `apps/account-service/src/account/application/commands/process-account-command/process-account-command.handler.ts` (`RESERVATION_NOT_FOUND` -> `REJECTED`)
  - `apps/tuition/migrations/0005_protect_terminal_deletes.sql` (new)
- **Implementation Tasks:**
  1. Move `UniversityGatewayPort` into `payment/application/ports/`, route `InitiatePaymentHandler`, `stepRevalidate`, `UniversityDispatchRunner`, and `LookupTuitionQueryHandler` exclusively through ACL, and remove duplicate University dispatch methods from `PaymentSagaOrchestrator`.
  2. In `stepRevalidate`: retry `{ kind: 'unavailable' }` with exponential backoff (never instant terminal `FAILED`); merge `obligationGuardRepository.claim` + `AWAITING_RESERVE_REPLY` + `ReserveFundsCommand` into 1 Prisma `$transaction`; release guard on any pre-acceptance failure; **retain** guard on `SUCCEEDED`.
  3. Persist immutable `request_envelope`, `request_fingerprint`, and DB-clock `dispatch_permitted_at` at `placeHold`; pass exact persisted `requestEnvelope` to `submit` and `close`; in `HttpUniversityGatewayAdapter`, disambiguate `409 IDEMPOTENCY_CONFLICT` identically to `ALREADY_PAID` via `inquirePayment` (never blind release!); in `UniversityDispatchRunner.executeAwait`, handle `closureDecision.outcome === 'CONFIRMED'` -> capture, and resubmit immutable `requestEnvelope` if `inquire` returns 404 before `acceptUntil`; store University's canonical `TerminalResult` on `payment.markSucceeded`; stop mapping `ReleaseResult.RESERVATION_NOT_FOUND` to `SUCCESS`.
  4. In `ReceiveUniversityOutcomeHandler` / `ApplyUniversityOutcomeUseCase`: lock `payments` -> `payment_sagas FOR UPDATE` FIRST; validate existence, `requestFingerprint`, and non-`PENDING_OTP`/`EXPIRED` before writing `university_inbox` (write `settlement_quarantine` on anomaly and return `409`); verify `evidence_hash` on duplicate `event_id`; guard `COMPENSATING` (idempotent `204` on duplicate `REJECTED`/`CLOSED`, quarantine + alert on `ACCEPTED` during `COMPENSATING`).
  5. Add `tuition_db` `0005_protect_terminal_deletes.sql` extending `publish_terminal_confirmation` to `BEFORE INSERT OR UPDATE OR DELETE` blocking deletion of published terminal confirmations/settlements (zero Kafka/Debezium added to University!).

#### WS-7: Reconciliation Prisma Adoption, Automated Audits & Saga-Fenced Repair

- **Objective & Scope:** Migrate `reconciliation-service` to Prisma ORM, restore automated five-way reconciliation (`E2`), fix dead `AuditAccountingLagHandler` & `PaymentGrpcController` (`NEW-04`), and route ALL repairs through `payment-service` (`E1`/`E3`).
- **Issues Addressed:** `F-12 (E1/E3)`, `F-29 (E2)`, `NEW-04`.
- **Affected Files / Modules:**
  - `apps/reconciliation-service/prisma/schema.prisma` (new -> `@prisma/client-reconciliation`) & `migrations/0002_cursors_quarantine_and_discrepancy_guards.sql` (new)
  - `apps/reconciliation-service/src/reconciliation/infrastructure/{persistence/prisma*,scheduling/reconciliation.runner.ts,clients/*.ts}`
  - `apps/reconciliation-service/src/reconciliation/application/commands/{reconcile-terminals,audit-accounting-lag,audit-orphan-holds,redrive-work,resolve-discrepancy}/*.ts`
  - `apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.ts` & `application/commands/request-safe-hold-resolution/` (new)
  - `apps/account-service/src/account/presentation/grpc/account-grpc.controller.ts` & read discovery queries
  - `packages/contracts/proto/ibanking/{payment,account}/v1/*.proto`, `package.json`, `Dockerfile`
- **Implementation Tasks:**
  1. Write `reconciliation_db` `0002_*.sql` (`reconciliation_cursors`, `discrepancy_type` `CHECK`, `UNIQUE (payment_id, discrepancy_type) WHERE resolved = false`, `resolved_at`/`resolved_by`/`resolution_note`, `INDEX reconciliation_pages(recorded_at DESC)`, `settlement_quarantine.digest NOT NULL UNIQUE`) and `apps/reconciliation-service/prisma/schema.prisma` + `PrismaService` + Prisma repositories.
  2. Fix `PaymentGrpcController.getPayment` (return real `created_at_iso`, `completed_at_iso`, `dispatch_permitted_at_iso`, `accept_until_iso`) and `getPaymentTimeline` (`formatUtcMicrosecondIso`); add read-only discovery RPCs (`ListActiveReservationsOlderThan`, `ListCapturedReservationsSince`) on `account-service`, and Saga-fenced `RecoverPaymentOutcome`, `RequestSafeHoldResolution`, and `RedriveStalledSaga` on `payment-service`.
  3. Permanently remove `accountClient.releaseReservation()` from `reconciliation-service` and delete direct `Reserve/Capture/Release/PostJournal` mutating gRPC RPCs from `account-service` & `ledger-service` (now Kafka-only!). Route `AuditOrphanHoldsHandler` resolutions strictly through `payment-service.RecoverPaymentOutcome` / `RequestSafeHoldResolution` (validating University 404 body `code === 'OPERATION_NOT_FOUND'`).
  4. Fix `AuditAccountingLagHandler` to audit `CAPTURED` reservations older than `ACCOUNTING_LAG_THRESHOLD_SECONDS` against balanced 2-leg `CAPTURE` journals matching `(account_id, amount_vnd)` (rejecting empty `entries: []` as `AMOUNT_MISMATCH`).
  5. Fix `ReconcileTerminalsHandler` & `ReconciliationRunner`: persist high-watermark `last_export_position` in `reconciliation_cursors` (never reset to `null`), guard runner with `pg_try_advisory_lock`, await in-flight cycle on `stop()`, forward lost callbacks (`AWAITING_UNIVERSITY`/`PROCESSING` + terminal University) to `payment-service.RecoverPaymentOutcome`, schedule all 3 automated audits, fix `findByPaymentIdAndType` (`AND resolved = false`), add `GET /api/v1/reconciliation/quarantine`, wire `RedriveWorkHandler` to `payment-service.RedriveStalledSaga`, and add 3s gRPC deadlines + `close()` on all clients.

---

### Phase 4 — Notifications, Banking-Only CQRS Projection, SSE & Web Alignment (Parallelizable: `WS-8` || `WS-9`)

#### WS-8: Notification Service Prisma Adoption, 3-Phase TX Decoupling & Delivery Outbox

- **Objective & Scope:** Migrate `notification-service` to Prisma ORM, remove external gRPC/SMTP I/O from PostgreSQL transactions (`F4`), fix DLQ loss & blank OTPs, and emit `banking.email.delivery-recorded.v1`.
- **Issues Addressed:** `F-15 (F4)`.
- **Affected Files / Modules:**
  - `apps/notification-service/prisma/schema.prisma` (new -> `@prisma/client-notification`) & `migrations/0002_notification_outbox_and_lease.sql` (new)
  - `apps/notification-service/src/notification/{domain/entities/email-delivery.entity.ts,application/commands/process-email-job/process-email-job.handler.ts,infrastructure/**}`
  - `package.json`, `Dockerfile`
- **Implementation Tasks:**
  1. Write `notification_db` `0002_*.sql` (`email_deliveries` add `'IN_PROGRESS'` + `lease_until`; create `notification_outbox_events` with `published_at`/`relay_attempts`/`next_attempt_at`/`quarantined_at`/`last_error`) and `apps/notification-service/prisma/schema.prisma` + `PrismaService` + Prisma UoW/repos + start `TransactionalOutboxRelay`.
  2. Refactor `ProcessEmailJobHandler` to strict **3-phase execution**: short TX 1 (`IN_PROGRESS` + `lease_until` + `incrementAttempt()`) -> unlocked external I/O (3s gRPC `ClaimOtpDelivery` mapping errors to retryable `FAILED`, asserting `SUCCESS && /^\d{6}$/`, SMTP send with Kafka `heartbeat()`) -> short TX 2 (persist final status + append `banking.email.delivery-recorded.v1` + append retry/DLQ message to `notification_outbox_events` so DLQ is never lost!).
  3. Redact PII (`recipientEmail`) in `banking.email.dlq.v1` envelopes and avoid blocking OTP retries behind 60s receipt retries.

#### WS-9: Payment-Only Watermarks, Banking-Scoped MongoDB Projection, SSE & Web Alignment

- **Objective & Scope:** Fix monotonic `payerSeq` (`F1`), zero-DLQ Banking-only MongoDB projection + rebuild (`F2`), accurate multi-replica SSE (`F3`), method-aware Gateway routing + Web DTO alignment (`NEW-01`), and watermark-checked fallback (`NEW-05`).
- **Issues Addressed:** `F-13 (F1)`, `F-14 (F2/F3)`, `NEW-01`, `NEW-05`.
- **Affected Files / Modules:**
  - `apps/payment-service/src/payment/infrastructure/persistence/{prisma-payment-outbox.repository.ts,prisma-payment-status.dao.ts}` & `payment-saga.orchestrator.ts` (fix malformed `failed.v1`) & `initiate-payment.handler.ts` (`otpExpiresAt`) & `payment-grpc.controller.ts` (`GetPayerWatermark`, `ListPaymentsByPayer`)
  - `apps/account-service/src/account/infrastructure/persistence/prisma-account-outbox.repository.ts` & `update-customer-account.handler.ts`
  - `packages/contracts/{events.ts,sse.ts,http-payments.ts (new shared HTTP DTO schemas)}`
  - `apps/history-projection-service/src/{projection/**,events/**,presentation/**}` (including new `read-model-rebuilder.service.ts` + CLI entry)
  - `docker/gateway/nginx.conf`, `apps/web/src/api/banking.ts`, `apps/web/src/hooks/use-banking-events.ts`
- **Implementation Tasks:**
  1. **Single-Owner Payment Watermarks (`F1`):** In `PrismaPaymentOutboxRepository.append()`, increment `payer_watermarks` **EXCLUSIVELY** for `KAFKA_TOPICS.PAYMENT_EVENTS` (`banking.payment.*`) — NEVER for `banking.email.receipt-requested.v1` or Saga commands! Fix malformed `banking.payment.failed.v1` payloads in `payment-saga.orchestrator.ts:221-265`; emit real `customer.version`/`account.version` on `account-service` events; align balance-update event schema in `packages/contracts/events.ts`.
  2. **Banking-Only MongoDB Projection & Rebuild (`F2` + `Decision 3`):** Update `MongoPaymentProjectionRepository` so `payer_projection_watermarks.paymentMaxContiguousSeq` advances ONLY on `banking.payment.*`; fence `customer_snapshots` by `customer.version`/`account.version`; apply `banking.email.delivery-recorded.v1` idempotently by `(paymentId, kind, statusRank)`; treat `E11000` on `processed_events` as idempotent no-op; protect `tuition.status = 'PAID'` from `enrichFromSnapshots`; **remove dead `tuition.obligation.events.v1` & `student.profile.events.v1` subscriptions** from `ProjectorRunner` (using persisted payment-time `studentId`/`studentName`/`amountVnd` snapshot from `initiated.v1`). Build `RebuildReadModelService` + `pnpm ops:rebuild-read-model` pulling paginated snapshots via read-only gRPC from `account`, `payment`, `ledger`, and `notification` into MongoDB with incremented `generation`.
  3. **Fix SSE & Gateway Routing (`F3` + `NEW-01`):** Fix `MongoSseCatchupDao` (`captured.v1 -> SUCCEEDED`, real `deliveryStatus`, valid `otp-verified.v1`, `EMAIL_EVENTS`, `balance.updated`, descending-then-reverse catch-up + initial balance snapshot); separate `SseBrokerService` payment `payerSeq` vs `accountVersion` tracking; restore per-instance `groupId: banking-sse-${instanceId}-v1` + Kafka reconnect watchdog; fix `nginx.conf` (`chunked_transfer_encoding on; gzip off; proxy_send_timeout 3600s;` on SSE, and method-aware `/api/v1/payments` routing `GET` -> `history_projection_upstream`, `POST` -> `payment_upstream`).
  4. **Watermark-Checked Fallback & Web Alignment (`NEW-01` + `NEW-05`):** Align `InitiatePaymentHandler` (`otpExpiresAt`), `PrismaPaymentStatusDao` (`deliveryStatus`, mapped status), and `apps/web/src/api/banking.ts` on shared `@ibanking/contracts` response schemas; wire real `paymentService.getPayerWatermark` vs `mongoWatermark` comparison in `CqrsPaymentStatusRouter`, `CqrsPaymentTimelineRouter`, and `CqrsPaymentHistoryRouter` (adding `ListPaymentsByPayer` fallback; stop swallowing Mongo outages as `[]`!); fix `use-banking-events.ts` `handleOnline` cleanup.
- **Atomic Delivery Unit:** Nginx method-aware `/api/v1/payments` + `payment-service` DTOs + `apps/web/src/api/banking.ts` MUST deploy together.

---

### Phase 5 — Lightweight Internal gRPC Auth, Architecture Fitness & Legacy Monolith Retirement (`WS-10` -> `WS-11`)

#### WS-10: Lightweight Internal gRPC Auth & Clean Architecture Boundary Enforcement

- **Objective & Scope:** Implement minimal-but-sufficient internal gRPC authentication/authorization (`Decision 4`) and enforce Clean Architecture boundaries across all 9 active backend services.
- **Issues Addressed:** `F-30 (G1)`, `F-31 (login rate limit & remaining G3)`, `NEW-09 (architecture-boundaries)`, `NEW-10 (Clean Arch / dead code)`.
- **Affected Files / Modules:**
  - `packages/runtime/grpc.ts` (service token + `x-service-id` metadata auth interceptor, per-RPC caller allowlist table per Doc C AD-8, mandatory 3s default deadline)
  - All 4 gRPC servers & all gRPC client adapters (`client.close()` on `OnApplicationShutdown`)
  - `apps/*/src/*/application/**` (remove `@nestjs/common`, `NotFoundException`, direct `@ibanking/runtime` crypto imports -> inject `OtpCryptoPort`, pure constructors wired in `*.module.ts`)
  - `tests/architecture-boundaries.spec.ts` (expand `serviceRoots` & `contexts` to cover **all 9 active services**)
  - `docs/13-operations-runbook.md` (document local-dev security boundary vs. real production TLS/mTLS mesh, Kafka SASL/ACL, PG SSL/non-owner roles, Mongo auth, and corporate VPN on `:8081`)
- **Implementation Tasks:**
  1. Add `INTERNAL_GRPC_TOKEN` (or per-service token map) + `x-service-id` metadata injection & timing-safe server interceptor + per-RPC caller allowlist enforcement in `packages/runtime/grpc.ts` (locking `ClaimOtpDelivery` strictly to `notification-service` and recovery RPCs strictly to `reconciliation-service`); enforce 3s default deadlines & shutdown `client.close()` everywhere.
  2. Add bounded login rate limiting on `POST /api/v1/auth/login` in `account-service`; remove unused dead code (`UniversityTerminalClient.close`, unused `ACCOUNT_CLIENT_PORT` in `history-projection`, unused `consumer_inbox` tables where service consumes no Kafka topics).
  3. Clean remaining Application-layer framework imports across all 7 Banking microservices and expand `tests/architecture-boundaries.spec.ts` to assert inward-only Clean Architecture boundaries across all 9 active services.

#### WS-11: Legacy Monolith Retirement (`apps/banking`, `compose.yaml`) & Verification Cutover (`Decision 2`)

- **Objective & Scope:** Safely retire the entire legacy monolith while preserving all valuable scripts, tests, diagram validators, and operational capabilities in the microservices architecture.
- **Issues Addressed:** `Decision 2` (Legacy Removal), `NEW-09`, `NEW-10`, Documentation Drift.
- **Mandatory Pre-Deletion Preservation Checklist (All Must Pass BEFORE `git rm`):**
  1. `pnpm ops:rebuild-read-model` executes `history-projection-service`'s `RebuildReadModelService` against `compose.microservices.yaml` and passes parity test.
  2. `scripts/seed-local.mjs` seeds `account_db`, `student_db`, and `tuition_db` cleanly against `compose.microservices.yaml` (`pnpm seed:local` succeeds).
  3. All high-value regression/chaos/SSE/settlement/Playwright UI tests from legacy `tests/{compose,e2e,settlement,sse,operations}.test.mjs` are ported into the microservices T2/T3/T4 suites (Document E) and wired in `package.json` (`test:integration:db`, `test:e2e`, `test:chaos`).
  4. `tools/diagrams/lib/erd/sql-schema.mjs` & `tools/diagrams/lib/mongo/mongo.mjs` validate the 6 Banking logical DB schemas + `tuition` + `student` + `history-projection-service` (`pnpm diagrams:validate` passes).
  5. Retire legacy monolith-only `apps/web/src/durability-app.tsx` / `durability.html` / `api/durability.ts` (preserving customer SPA on `:8080` and `admin.html` on `:8081`).
- **Removal & Documentation Cutover Tasks:**
  1. Delete `apps/banking/`, `compose.yaml`, `compose.faults.yaml`, legacy `gateway/default.conf.template`, unused Debezium connector configs (`debezium/register-connectors*`, moving topic init cleanly to `docker/kafka/init-topics.mjs`), and legacy monolith test files once ported.
  2. Clean `package.json` (`prisma:generate` covering all 8 active Prisma schemas: 6 Banking + `tuition` + `student-management`; `build:services` & `typecheck` removing `@ibanking/banking`; clean `test:*` scripts) and `Dockerfile` (remove monolith build/runtime stages, add Prisma client generation for all 8 services).
  3. Update `README.md`, `AGENTS.md`, `docs/adr/0008` (amend to Banking-only MongoDB projection + REST-only University), `docs/adr/0009` & `0010` (reflect polling leader-locked outbox, `:8081` admin gateway, lightweight gRPC auth, Prisma adoption), and `PROGRESS.md`.
- **Acceptance Criteria:** Zero references to `apps/banking` or `compose.yaml` remain in active scripts/CI/Docker; `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm diagrams:validate`, `pnpm test:integration:db`, and `pnpm test:e2e` all pass 100% against `compose.microservices.yaml`.
