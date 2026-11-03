# 11 — Ordered Agent Implementation Plan and Milestone Gates

**Operating mode:** Work incrementally. Do not claim to implement the whole project in one unverified sweep. On every complete task: run tests, update documentation and `PROGRESS.md`, explain any design deviation, then proceed if the next task is unblocked.

## Phase 0 — Source review and decision freeze

**Tasks**
1. Read assignment screenshots and rubric; validate `00-source-analysis.md` and `12-rubric-traceability.md`.
2. Collect blocking decisions D-01..D-04, D-09/D-14. Prefer a single focused question batch to user if required.
3. Approve service/data ownership and OTP failure semantics; record ADRs.
4. Update SRS/business-rule versions to `APPROVED` only after decisions.

**Gate:** No unresolved *blocking* ownership/semantics decision.

## Phase 1 — Diagrams and contracts (before persistence implementation)

1. PlantUML Use Case Diagram with actors and all required use cases.
2. Domain model/context map from approved ownership.
3. Canonical ERD, PK/FK/UNIQUE/CHECK strategy and index review.
4. C4/Microservices architecture diagram with service-to-service communication.
5. Payment + OTP state diagrams and end-to-end sequence diagram.
6. Versioned OpenAPI spec and error model (at least main endpoints).

**Gate:** Diagram and API review shows no cross-service mutable data ownership confusion; every required rubric diagram exists as editable source.

## Phase 2 — Workspace and infrastructure

1. pnpm monorepo, strict TypeScript, common lint/format/testing settings.
2. NestJS containers: gateway, identity, academic-directory, payment, notification; React web skeleton.
3. Separate Postgres databases/schemas, migrations, seeds, Docker Compose, Mailpit.
4. Typed Zod config per service, DI tokens, health checks, structured correlation logging.
5. Minimal cross-service HTTP call and one integration test that proves independent processes communicate.

**Gate:** Clean machine can start stack and health endpoints; no magic hardcoded ports/secrets/images.

## Phase 3 — Identity and student lookup vertical slice

1. Seed demo users with password hashes; LoginCommand + JWT adapter.
2. Authorization guard and `GetMyProfileQuery`.
3. Seed students; `GetStudentQuery` + MSSV lookup route.
4. Basic UI login and lookup workflow against real API.

**Gate:** User can log in, view readonly details, look up valid/invalid MSSV; no registration requirement introduced.

## Phase 4 — Financial domain, persistence and initiation

1. Build VOs and aggregates/policies with unit tests.
2. Create financial migrations: wallet, canonical invoice, payment, OTP, ledger, idempotency key.
3. Implement `GetWalletBalanceQuery`, `GetTuitionInvoiceQuery`, `ListMyPaymentsQuery`.
4. `InitiateTuitionPaymentCommand` with immutable amount, server payer, DB idempotency and OTP generation.
5. Notification Service OTP internal API + Mailpit E2E check; no plaintext OTP persistent logs.

**Gate:** User can begin a payment, receive OTP email and query a durable pending payment. No money moved yet.

## Phase 5 — Atomic final settlement (highest priority)

1. Implement UnitOfWorkPort and PostgreSQL transactional adapter.
2. Atomic invoice claim + conditional wallet debit + unique ledger + payment final state + OTP consume.
3. Conditional failure path and transaction rollback semantics.
4. Handler-level and real-DB integration tests for success, insufficient balance, already paid and OTP invalid/expired.
5. Add idempotent finalization retry and `GET payment` timeout recovery.

**Gate:** Every success changes all financial records atomically; failure changes none of those financial facts. No remote calls inside transaction.

## Phase 6 — Concurrency proof (rubric critical)

1. Implement same-wallet race test against real PostgreSQL with coordinated overlap.
2. Implement same-invoice/different-wallet race test.
3. Test duplicate keys, OTP replay, retry and DB deadlock/rollback behavior.
4. Add repeatable fixture reset scripts and live race demo CLI/endpoint (access-controlled and demo-only if HTTP).

**Gate:** Both mandatory races pass repeatedly; DB-level assertions show no double debit/double payment.

## Phase 7 — Receipt reliability (recommended top-score enhancement)

1. Add outbox record to successful settlement transaction.
2. Separate relay worker and optional RabbitMQ infrastructure (document choice).
3. Consume `PaymentSucceeded.v1`, deduplicate notification intent, send receipt email.
4. Test relay crash, broker outage, duplicate event and notification downtime.

**Gate:** Payment success not dependent on email; outbox not lost on crash; no false claim of exactly-once SMTP.

## Phase 8 — Final UI, docs, deploy and defense

1. Full web flow with clear loading/errors, OTP screen, results and history.
2. Verify OpenAPI code parity and architecture diagrams match actual services.
3. Comprehensive README: setup, seed, migrations, tests, environment, demo.
4. CI or reproducible local scripts for lint/typecheck/unit/integration/E2E.
5. Live demo rehearsal including both concurrency cases; capture deterministic proof.

**Gate:** Runnable system, source diagrams, tests, and a presentation aligned with rubric.

## Required progress discipline

After **every task** log in `PROGRESS.md`:
- Timestamp or milestone ID, requirement IDs, changed files, design decisions.
- What runs and passes, exact commands/output summary.
- Known failures, uncommitted modifications and rollback/recovery cautions.
- Next single action and any blocker requiring user approval.

Do not defer progress updates until the end; this allows another agent to resume after context or credit exhaustion.

## Definition of the final "ready to demonstrate" state

- [ ] Every required functional requirement covered by working APIs/UI.
- [ ] Actual independent microservices communicate.
- [ ] Use Case, ERD and Architecture diagrams reflect current implementation.
- [ ] Real DB financial invariants tested and demonstrated.
- [ ] OTP uniqueness, expiration, one successful use and email implemented.
- [ ] Transaction history, paid status and balance are mutually consistent.
- [ ] OpenAPI, .env.example, Docker Compose, scripts and README are current.
- [ ] Tests pass without manual hidden setup.
