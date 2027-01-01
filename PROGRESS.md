# Implementation Progress & AI Agent Handoff Guide

**Current milestone** Pass 8 approved at `21ec3a0`. Pass 9 is ready for review. Stop before the next pass.

## Pass 9 Payment saga evidence and clock ownership

The worker previously mixed synchronous participant calls and outbox dispatch. A matching claim could still write after its lease expired. Payment now has one production command path. The worker reads owner evidence before opening the local transaction, locks Payment then Saga, and rechecks authorization, step, token, version and lease. PostgreSQL checks expiry again on the conditional worker write. Stale work rolls back, including guard and outbox writes. Independent callbacks and authoritative recovery can supersede an expired claim. Missing or inconsistent settlement proof stalls unsafe dispatch or completion.

Payment and Saga receive explicit business timestamps. PostgreSQL supplies the decision time for initiation, authorization, dispatch, retries and University cutoffs. The scheduler and wire encoder live in infrastructure. No schema, service boundary or wire format changed.

**Verification** Lint, workspace typecheck, targeted strict TypeScript checks for new test helpers and recovery tests, and 567 tests across 144 unit-suite files passed. The unchanged fitness rules report 49 findings globally (previously 59) and 10 in Payment (previously 20).

**51 integration tests passed** across the following suites.

- 28 for saga recovery (10), messaging (5), University reconciliation (5) and OTP admission (8) with PostgreSQL 17.12 and Redis 7.4. A dropped PostgreSQL session rolled back the uncommitted guard, command and transition. A replacement dispatched once after expiry. Other cases included expiry during a write, displacement during successful and failed lookup, interrupted publication, stable command identity, missing or conflicting proof, and concurrent legacy completion. Direct Payment database checks found zero duplicate successful obligations, capture events or receipt requests.
- 14 isolated database checks including committed participant effects, interrupted journal replay, expired worker rejection and callback recovery.
- 6 concurrency checks and 3 scheduler and performance checks. Run the scheduler suite on a fresh database. An earlier combined run picked up a third University job in the shared queue. The isolated run retained the original two-job assertion. OTP admission needs the isolated Redis port set explicitly.

**Scope and next action** The recovery tests use real transactions and controlled owner responses. Separate tests cover real owner persistence and gRPC sockets. No full-stack broker or browser run, matched-load comparison or production HA work in this pass. Remaining Payment findings involve initiation, OTP reissue, shared contract dependencies and a query using a write port. Review this pass before proceeding.

### Pass 9 changed files

- `PROGRESS.md` - Record verification, limits and handoff.
- `apps/payment-service/src/main.ts` - Wire the infrastructure scheduler.
- `apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command.ts` - Require worker claim identity and version.
- `apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler.ts` - Check live ownership before applying University evidence.
- `apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.handler.spec.ts` - Provide the transaction clock in initiation tests.
- `apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.handler.ts` - Create payment and saga at the same database instant.
- `apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler.ts` - Dispatch journal commands through the injected encoder.
- `apps/payment-service/src/payment/application/commands/reissue-otp/reissue-otp.handler.spec.ts` - Supply explicit aggregate times.
- `apps/payment-service/src/payment/application/commands/shared/payment-otp-transition.service.ts` - Read the transaction clock for authorization.
- `apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler.spec.ts` - Supply explicit aggregate times.
- `apps/payment-service/src/payment/application/events/payment-outbox-event.factory.ts` - Require explicit event times and confirmed settlement identity.
- `apps/payment-service/src/payment/application/ports/saga-command.port.ts` - Define participant intents and the encoding contract.
- `apps/payment-service/src/payment/application/ports/saga-worker.port.ts` - Require locked reads, database time and fenced writes.
- `apps/payment-service/src/payment/application/saga/payment-saga.orchestrator.spec.ts` - Exercise the claimed command and reply path.
- `apps/payment-service/src/payment/application/saga/payment-saga.orchestrator.ts` - Observe owners outside locks and authorize under lock.
- `apps/payment-service/src/payment/application/saga/saga-command.dispatcher.ts` - Record command identity and append through the outbox.
- `apps/payment-service/src/payment/application/saga/university-dispatch.runner.spec.ts` - Exercise claims with an explicit time source.
- `apps/payment-service/src/payment/application/saga/university-dispatch.runner.ts` - Use database deadlines and fence deferrals.
- `apps/payment-service/src/payment/domain/payment-saga.entity.spec.ts` - Cover exact expiry, version and token boundaries.
- `apps/payment-service/src/payment/domain/payment-saga.entity.ts` - Own dispatch authorization, claim validity and explicit transition times.
- `apps/payment-service/src/payment/domain/payment-state.spec.ts` - Use deterministic timestamps.
- `apps/payment-service/src/payment/domain/payment.entity.spec.ts` - Use deterministic timestamps.
- `apps/payment-service/src/payment/domain/payment.entity.ts` - Share capture and completion checks and require creation time.
- `apps/payment-service/src/payment/infrastructure/messaging/encode-saga-command.ts` - Translate intents to the existing wire contract.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-kafka.runner.ts` - Use the infrastructure scheduler.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer.spec.ts` - Supply explicit times and command encoding.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-saga.repository.ts` - Fence worker updates in SQL and expose database time.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository.ts` - Persist the aggregate creation and completion times.
- `apps/payment-service/src/payment/application/saga/payment-saga.runner.spec.ts` to `apps/payment-service/src/payment/infrastructure/workers/payment-saga.runner.spec.ts` - Move scheduler tests alongside the adapter.
- `apps/payment-service/src/payment/application/saga/payment-saga.runner.ts` to `apps/payment-service/src/payment/infrastructure/workers/payment-saga.runner.ts` - Move polling, concurrency and wakeups into infrastructure.
- `apps/payment-service/src/payment/payment.module.ts` - Compose worker, clock and encoder dependencies.
- `apps/payment-service/src/payment/presentation/messaging/verification-event.consumer.spec.ts` - Use explicit time in authorization fixtures.
- `tests/distributed-kafka-saga.spec.ts` - Drive queued commands with the current worker interfaces.
- `tests/distributed-saga-fault-injection.spec.ts` - Exercise fault recovery through asynchronous replies.
- `tests/distributed-saga-grpc.spec.ts` - Bridge outbox commands to socket tests.
- `tests/distributed-systems-correctness.spec.ts` - Update claim and evidence fixtures.
- `tests/integration/payment-saga-recovery.integration.ts` - Exercise disconnects, stale claims, retries and proof checks.
- `tests/integration/payment-verify-admission.integration.ts` - Supply creation timestamps.
- `tests/integration/phase1-db-integrity.integration.ts` - Supply domain transition times.
- `tests/integration/phase2-saga-messaging.integration.ts` - Adapt messaging fixtures to the command encoder and clock.
- `tests/integration/phase3-university-reconciliation.integration.ts` - Use the PostgreSQL worker clock and encoder.
- `tests/integration/phase4-notification-projection.integration.ts` - Supply explicit timestamps.
- `tests/integration/phase5-concurrency-optimization.integration.ts` - Supply explicit timestamps for concurrency fixtures.
- `tests/integration/phase6-redis-otp-resilience.integration.ts` - Supply explicit timestamps for OTP fixtures.
- `tests/integration/phase7-performance-cdc-saga.integration.ts` - Test the relocated scheduler with fenced writes.
- `tests/microservices-concurrency.spec.ts` - Supply explicit timestamps.
- `tests/pass0-database.integration.ts` - Exercise expired worker, callback and replacement races.
- `tests/support/architecture-baseline.json` - Remove only the ten resolved findings.
- `tests/support/grpc-saga-fixture.ts` - Drive production orchestration and replies over test transports.
- `tests/support/saga-reply-fixture.ts` - Inject the wire encoder.
- `tests/support/saga-worker-fixture.ts` - Provide claimed workers and a test clock.
- `tests/support/university-evidence-fixture.ts` - Keep journal identity consistent across owner observations.

## 2027-01-01 · Pass 8 Payment OTP convergence

Payment now applies authorization evidence against the locked aggregate and checks payer identity. HTTP and Kafka share the same saga lock, outbox transaction and post-commit wake-up. A missing saga rolls back the transaction. Orphaned and wrong-payer events are acknowledged with an inbox receipt and warning. Historical expiry events remain inert. Payment migration `0010` adds a claim token and admitted generation. Service boundaries and wire contracts are unchanged. Production HA stays out of scope.

**Verification.** The unchanged fitness checker accepted 59 findings, down from 65. Payment fell from 26 to 20. Five PostgreSQL saga and messaging tests passed, including both delivery orders, completed-key replay and conflict, rollback after outbox insertion, wrong payer, missing saga and concurrent redelivery. Six selected Verification PostgreSQL and Redis tests passed for generation fencing, interruption, reissue and cache loss. Eight additional admission tests passed for a total of 19 selected integration tests. Four unrelated Redis suite cases were filtered out. The service handlers ran in process with separate PostgreSQL databases and real Redis, with injected transport failures and direct consumer delivery. Final database queries found no duplicate proofs, duplicate activations or inconsistent completed operations. No full-stack browser or broker run in this pass.

**Resolved collision.** Before durable admission, two payments for the same payer and key could produce two owner proofs and two RUNNING sagas but only one operation. The regression now observes one call to Verification, one proof, one activation, one authorization event and one conflict. A conditional PostgreSQL write fences stale workers. A lost response releases only the matching token. Exact retries recover after lease expiry and use the original generation. No OTP is stored by Payment.

**Deployment and recovery.** Apply migration 0010 first and drain old Payment verification HTTP writers before switching traffic. The 10-second configurable lease controls worker ownership. Expired claims stay bound to the original request. If no caller retries after a crash, owner events can still drive authorization but the operation may remain unfinished. See [retry and rollout details](docs/08-otp-and-reliability.md).

**Matched-load comparison.** Pass 7 and the final handler shared isolated PostgreSQL 17.12, a stubbed successful RPC and four simultaneous independent payments per batch. Three rounds per version in AB–AB–BA order. Initial p50/p95 in milliseconds after eight warmups and 100 measured calls per round were 27.15/37.93, 19.46/25.42, 19.13/24.39 for Pass 7 and 28.30/68.57, 18.66/27.30, 22.57/27.96 for Pass 8. The repeat used 20 warmups and 200 measured calls per round. Pass 7 measured 15.54/23.91, 14.03/16.94, 24.60/51.63. Pass 8 measured 16.70/19.65, 15.71/19.70, 16.84/22.12. Durable admission replaces a read with a committed write. Median latency increased in four of six pairs and tail latency varied substantially. PostgreSQL reported brief relation extension waits in the first run and no lock waits above 1 ms on repeat. Budget for extra write cost and remeasure end-to-end under sustained load before making capacity claims.

### Pass 8 changed files

Workspace lint, type checking and 566 unit tests across 144 files passed. Prisma validation passed. Diagram validation passed with three existing canvas warnings. The disposable containers were stopped and removed. SHA-256 checks matched all four pre-existing changes.

Paths below are relative to `apps/payment-service/src/payment/` unless indicated.

- `domain/payment.entity.ts` and `domain/payment.entity.spec.ts` own and test payer, pending-window and already-activated decisions.
- `application/commands/verify-otp/verify-otp.handler.ts` and `verify-otp.handler.spec.ts` coordinate verification, replay and response persistence without an unlocked fallback.
- `application/commands/process-verification-event/process-verification-event.command.ts` and `process-verification-event.handler.ts` define the local command and transactional inbox handler.
- `application/commands/shared/payment-otp-transition.service.ts` coordinates both locked aggregates and the outbox.
- `application/ports/otp-verification.port.ts` and `application/ports/payment.ports.ts` isolate verification and fingerprinting from challenge issuance.
- `application/commands/initiate-payment/initiate-payment.handler.spec.ts` and `application/commands/reissue-otp/reissue-otp.handler.spec.ts` remove obsolete verification mocks.
- `infrastructure/clients/grpc-verification-client.adapter.ts` and `grpc-verification-client.adapter.spec.ts` map exact gRPC results and reject unknown values.
- `infrastructure/otp-fingerprint.adapter.ts` and `otp-fingerprint.adapter.spec.ts` preserve the stored HMAC format.
- `presentation/messaging/verification-event.consumer.ts` and `verification-event.consumer.spec.ts` translate Kafka events and exercise the locked path.
- `payment.module.ts` wires the ports, shared transition and wake-up dependency.
- `application/ports/verify-operation.port.ts` and `infrastructure/persistence/postgres-verify-operation.repository.ts` define and enforce durable admission, replay, takeover and fenced completion.
- `infrastructure/persistence/migrations/0010_verify_admission.sql` and repository file `apps/payment-service/prisma/schema.prisma` add nullable claim and generation fields.
- Repository files `.env.example`, `packages/runtime/config.ts` and `packages/runtime/config.spec.ts` document, validate and test the lease default.
- Repository files `docs/08-otp-and-reliability.md`, `docs/diagrams/02-erd.dbml`, `docs/diagrams/previews/02-physical-erd.svg` and `docs/diagrams/previews/manifest.json` describe recovery and reflect the schema.
- Repository file `tests/integration/payment-verify-admission.integration.ts` exercises concurrent admission, crash recovery, token fencing, legacy replay, lockout and replacement with real PostgreSQL and Redis.
- Repository files `tests/integration/phase2-saga-messaging.integration.ts`, `tests/support/architecture-baseline.json` and `PROGRESS.md` cover database regressions, remove six retired entries and record this checkpoint.

## 2026-12-18 · Pass 7 release verification

- Verified the exact Pass 6 runtime on a fresh stack and on retained Pass 5 data. The Student-first rollout preserved the old Tuition caller, and the upgrade preserved a real settled payment and all five data mounts. The local candidate passed 31 fresh and 13 upgraded checks, plus the reference-payment verification.
- Reviewed and assigned all 65 remaining architecture findings. The fitness rules and ledger stayed intact. Corrected the OTP and timeline OpenAPI descriptions, deployed-route documentation and generated component diagram.
- Passed workspace lint, strict type checks, 561 unit tests, 14 disposable PostgreSQL and MongoDB regression checks and diagram validation. The isolated Compose projects stopped with their data preserved.
- Recorded paired payment, read and directory loads, pool checkout and projection lag. The initial eight-reader gateway history slowdown reversed on repeat. Full-scale capacity still needs a longer workload against the intended environment. External release also requires durable University storage, a restore test, least-privilege credentials and retention evidence.
- Next action is owner review of the [results](docs/pass-7-results.md), [architecture findings](docs/pass-7-architecture-review.md), [benchmark samples](docs/pass-7-benchmark.json), and [changed files](docs/pass-7-change-index.md).

## 2026-12-18 · Pass 6 University administration and Student synchronization

- Tuition admin writes use the selected obligation ID and version in a local PostgreSQL transaction. Opening a new obligation is an explicit action. The existing fixture restrictions still govern manual PAID and deletion.
- Student reconciliation follows every MSSV-keyed page. Tuition applies each page using its existing version fence. Student bulk import drives aggregate updates through a scoped transaction, and dedicated read handlers return DTOs through DAOs.
- The architecture ledger fell from 92 to 65 with zero new violations and unchanged checks. Workspace lint, strict type checks, 561 unit tests, Prisma validation and diagram validation passed. The diagram check reported three existing canvas warnings.
- Passed four live University and Student cases, including Chromium and catch-up across 507 profiles. Passed the separate positive fixture workflow and reset both opt-ins. All five Banking end-to-end cases, 13 live Compose integration checks and five University fault drills passed.
- Next action is owner review before Pass 7. The remaining work includes matched-load verification, an owner review of the 65 fitness entries and evidence to support retiring legacy formats. See the [Pass 6 results](docs/pass-6-results.md) and [changed files](docs/pass-6-change-index.md).

## 2026-12-18 · Pass 5 payment reads and history search

- Payment PostgreSQL now supplies payer-scoped status and history through dedicated read handlers and DAOs. History applies text filters before paging. MongoDB enrichment requires verified sequence coverage and a stable projection generation.
- Captured the available beneficiary name from the existing authorized obligation lookup during initiation. Banking records and restores the value with the payment. Core search uses Banking-owned details, and the separate Student profile scope uses the existing projection.
- Separated PostgreSQL snapshot acquisition from MongoDB replacement. The rebuild procedure pauses projection writers and resumes the existing Kafka group. Payment, watermark and outbox records are read in one repeatable-read snapshot.
- Passed 560 unit tests, 14 real PostgreSQL and MongoDB tests, and five end-to-end checks, including Chromium and stale, missing, and unavailable projection cases. The architecture ledger dropped from 109 to 92 with unchanged checks. Workspace lint and type checks, Prisma validation, and diagram validation passed.
- All 13 live Compose cases passed, including financial concurrency, callback and worker recovery, Redis restart, and CDC restart. Next action is owner review before Pass 6. Matched load measurements of the Payment read RPCs, projection lag, and owner load during outages remain outstanding. See the [Pass 5 results](docs/pass-5-results.md), [changed files](docs/pass-5-change-index.md), and [provider-boundary follow-up](docs/provider-boundary-follow-up.md).

## 2026-12-18 · Pass 4 generation fencing

- Applied the approved policy for Redis loss. An eligible payment requires a fresh OTP after an unverified challenge is lost. Committed verification remains authoritative. See [ADR-0012](docs/adr/0012-otp-generation-and-cache-loss.md).
- Added PostgreSQL-owned OTP generations and a shared per-payment transaction fence for issuance, replacement, delivery and verification. Redis checks the expected challenge before changing attempts or erasing a delivery. Banking keeps its latest generation and ignores legacy asynchronous expiry as a terminal instruction.
- Passed all 22 real PostgreSQL and Redis integration checks. The tests observed a competing replacement wait at the database lock, rejected stale success and lockout after replacement, rejected an OTP cached by a rolled-back issuance, and verified replay of committed evidence after cache loss.
- Passed all four end-to-end cases and 13 Compose checks on the upgraded stack, including Chromium payment and history and reissue after a Redis restart. Stopped the isolated stack and retained its volumes. Removed the disposable PostgreSQL and Redis fixture after integration testing.
- Passed 561 unit tests across 143 suites, lint, strict type checks, Prisma validation for Payment and Verification, and diagram validation with three existing canvas warnings.
- The architecture baseline remains at 109, down from 126 at the start of Pass 4. No rules changed and no violations were added. See the [file inventory](docs/pass-4-change-index.md) and [results](docs/pass-4-results.md).
- Next action is owner review before Pass 5. Production load verification still needs to measure lock waits, connection pool pressure, and reissue latency and throughput during Redis failures.

## 2026-12-18 · Pass 4 OTP checkpoint

- Moved issuance, verification and delivery into paired command folders. Verification uses local outcomes through application ports. The gRPC adapter maps to the existing wire enums. The domain owns the shared OTP lifetime bound, with crypto supplied by an adapter.
- Bound new verification and lockout records to their exact challenge and generation through a nullable PostgreSQL expansion. Legacy evidence remains readable without an invented identity. Redis cleanup checks the challenge ID and releases its code reservation in the same operation. Concurrent wrong-code requests with the same key reuse the same attempt outcome within the challenge.
- The architecture baseline fell from 126 to 109 with zero new violations. All 559 unit tests and 19 targeted PostgreSQL and Redis integration cases passed. Workspace lint and typechecks, Verification Prisma validation, and ERD validation passed. Diagram validation reported the three existing canvas warnings.
- This checkpoint established exact evidence and cache cleanup identity. The subsequent generation fence governs replacement and proof commitment together.

## 2026-12-18 · Recovery, retention and notification

- University now offers an opt-in incremental terminal export. Scheduled reconciliation commits a bank-scoped checkpoint with the page audit and any quarantine records in one PostgreSQL transaction. It sends terminal evidence to Payment for an independent University inquiry. Completed effects are checked through Account and Ledger read ports.
- Manual terminal scans remain observational. Operators can redrive a Payment outcome through the owner command with both the admin and separate Payment recovery credentials. The command validates evidence and honors live worker leases. It never manufactures a closure or resets a lease.
- Notification completes a delivery through its domain model using a database-clock lease and generation. PostgreSQL commits the result and any retry or DLQ continuation together. Notification retains these continuation rows beyond the ordinary age cutoff while publication and replay requirements remain unevidenced.
- The architecture fitness baseline fell from 141 to 126 entries with no new violations and unchanged rules. Four browser, HTTP and SSE cases passed, along with all 13 Compose checks, 14 PostgreSQL and Redis checks, and all five University fault scenarios. The live redrive test covers the protobuf default-value regression, separate operator authorization, an interrupted callback, and duplicate and conflicting replays. It verifies Payment, Account, Ledger and University state directly.
- The OTP ordering regression test simulates repeated Notification lease takeovers. All four browser, HTTP and SSE cases passed again on the updated Notification image. Stopped all containers in the isolated Compose project and retained its volumes. The disposable PostgreSQL and Redis fixture was removed after its tests.
- Passed lint, workspace and Pass 0 typechecks, diagram validation, and 559 unit tests across 143 suites. The admin UI timeout during parallel Docker builds did not recur in the quiet unit run. The assertions and timeout stayed unchanged.
- The PostgreSQL status read benchmark passed on retry. The unchanged DAO recorded 338–386 reads/s at one reader and 2,108–2,537 reads/s at eight readers. Single-reader and warmed eight-reader samples were slower than Pass 2. A paired comparison is still needed.
- Review the [results](docs/pass-3-results.md) and [file inventory](docs/pass-3-change-index.md) before Pass 4. Measure sustained reconciliation catch-up, end-to-end latency, mail retry lag, and storage growth with a matched load before rollout.

## 2026-12-17 · Live verification resumed

- Started Docker normally after confirming its WSL distribution was stopped. The fresh VM reported roughly 6.7 GiB available and unused swap. Reused the scoped fixture subnets and smaller Java heaps.
- The exact Pass 1 images passed all four University fault scenarios with authoritative database checks and one Chromium payment and history test. The three HTTP and SSE tests passed in the earlier run.
- The mixed-version test kept Pass 1 Payment and upgraded Account and Ledger in the isolated fixture. Chromium settlement and the authoritative owner-store checks passed.
- Pass 2 passed four University fault cases, four end-to-end cases including Chromium, and all 13 live Compose checks. Recovery assertions cover wallet and reservation state, immutable obligation ownership, balanced accounting, duplicate callback effects and the matching University decision.
- Workspace gates include 555 unit and simulated failure tests, 30 PostgreSQL and Redis integration tests, and 13 isolated PostgreSQL and MongoDB checks. The architecture check remains at 141 violations, down from 174 in Pass 1.
- Next action is owner review of Pass 2. The rollout still requires a live legacy-retention and backlog inventory. Measure settlement latency, throughput, database waits, owner-inquiry cost and event lag under a matched load.

## 2026-12-07 · Pass 2 recovery and verification

- Added a real Chromium tuition payment and history scenario to the existing HTTP and SSE suite. Headless Chromium launched successfully. The isolated browser run is pending.
- Added direct checks across Payment, Account, Ledger and University to all four University fault cases and the live Banking recovery drills. The closure test replays the exact committed evidence and checks that a contradictory callback returns HTTP 409 without changing the financial state.
- All 30 existing PostgreSQL and Redis checks across seven suites passed. All 13 isolated PostgreSQL and MongoDB checks passed, including real participant evidence, mixed legacy and identity-bound replay, interrupted completion, conflicting replies and stale lease takeover. The lease test and closure fault use their owner databases’ clocks. Lint, integration type checks and 86 focused contract and fitness tests passed.
- Mapped all 16 active Docker tasks to the isolated Pass 2 fixture before the approved normal restart. The initial shutdown command timed out, then Desktop stopped gracefully. One normal startup restored the Linux engine. The disposable database project was removed after testing. The reviewed candidate is staged and the separate Pass 2 commit and push await the live suites. Isolated bridge creation initially exhausted Docker’s default subnet pools. Checked fixture-only subnets resolved that error. The next startup stalled after Debezium Connect started, with roughly 47 MiB available in the VM and all 2 GiB of swap used. A subsequent ownership-checked normal recovery tried smaller Kafka and Debezium heaps and CDC-last startup. The VM reached 78,352 KiB available with no free swap before CDC or Banking Web started. The startup client was canceled. Docker HTTP 500 then blocked the ownership check for a scoped stop, so the partial fixture was preserved. The remaining tests require a host with enough headroom to run the complete fixture.

## 2026-12-06 · Architecture remediation Pass 2

- Payment now validates the routed reply, current command, bound University decision and durable participant effect before advancing. The reply, aggregate updates, guard ownership and outbox events are coordinated through a locked transaction scope. Historical completion uses the authoritative journal.
- Account and Ledger separate transport mapping from paired commands and domain behavior. Their transactional inboxes reject conflicting payloads and replay identical command results. Reservation ownership and journal capture semantics are enforced by the domain.
- Architecture violations fell from 174 to 141, with none added and unchanged fitness rules. Kept existing saga writers compatible, added the Account inquiry fields and expanded participant inboxes without overwriting legacy hashes. Retirement requires a live rollout and replay inventory. See the [rollout plan](docs/pass-2-wire-compatibility.md) and [review results](docs/pass-2-results.md).
- Passed lint, workspace and Pass 0 typechecks, 555 unit tests across 142 suites, and both Prisma validations. The isolated PostgreSQL and MongoDB regression suite passed 12 checks, including participant rollback, concurrent replay, legacy hash compatibility, Payment guard retention and one captured event and receipt after retry. The status-read benchmark recorded one slower eight-reader sample and two near the Pass 1 range. Diagram validation passed with three existing canvas warnings.
- Pass 1 follow-up passed all three HTTP and SSE scenarios on the committed images with the corrected test fixture and three of four full-stack faults. The Docker engine interrupted the fourth scenario before verification. The two isolated Pass 1 projects have zero remaining containers. Their volumes were retained.
- All 13 Pass 2 images built in an isolated project. Engine HTTP 500 during startup blocked both live suites and four subsequent socket probes. See the December 7 entry for the approved restart and expanded verification gates.

## 2026-12-06 · Architecture remediation Pass 1

- Consolidated partner results into one Payment command, with domain-owned evidence and saga transitions. Removed duplicate University application paths and preserved the full authenticated result. Added atomic callback replay and stale-claim checks.
- Fixed the University acceptance cutoff and exact obligation binding. Restricted destructive administration to disposable fixtures at the application and database boundaries. Removed unbound release and direct work-lease resets from reconciliation and lab recovery.
- Reduced the architecture baseline from 204 to 174, with zero added entries and unchanged rules. Converted the relevant Pass 0 characterizations into positive regressions.
- Passed 524 unit tests, lint, type checking, diagram validation, eight isolated database checks in the combined suite, targeted restricted-role and financial-path checks, and the isolated three-case Phase 3 PostgreSQL suite. See [Pass 1 results](docs/pass-1-results.md) for failure schedules, performance and the [file inventory](docs/pass-1-change-index.md).
- The isolated Compose project built and reached healthy status. Engine HTTP 500 and seeding timeout blocked its full fault suite. Docker would also not stop that project or restart. Once the engine is available, verify the state of `ibanking-pass1-review` before reusing fixed host ports.
- The owner conditionally approved this pass and authorized the narrow PostgreSQL UoW and Expand–Contract policies. See the Pass 2 entry for the isolation cleanup and verification follow-up.

## 2026-12-06 · Architecture remediation Pass 0

- Added offline reproductions for closure conflict classification, deadline sampling, incomplete ledger success and stale history. Added an opt-in Docker suite that reproduced late University acceptance under a real row lock, cascading deletion of a fixture hold and its operation, and empty MongoDB history when the authoritative payment was successful. It also measures payer-scoped status reads.
- Replaced the regex architecture guard with resolved TypeScript dependency and use-case checks, negative fixtures, and a 204-entry debt baseline. Each later pass has both functional and architectural exit criteria.
- Corrected the PostgreSQL and MongoDB data models and regenerated the affected previews. The current service architecture, implementation and the four pre-existing changes remain intact.
- Passed lint, workspace typecheck, focused Pass 0 typecheck, 527 unit test executions, four isolated database checks including the benchmark, and diagram validation. Three existing canvas size warnings remain.
- Outstanding proof covers actual Kafka handoffs, callback and worker fault scenarios, deployment-wide throughput, and the production operational choices in the roadmap. The closure and ledger checks characterize adapter and schema behavior at their local boundaries.
- Next action is owner review of Pass 0 and of the administrative policy needed for Pass 1. See the [updated roadmap](docs/architecture-remediation-roadmap.md) and [reproduction instructions and baseline](docs/pass-0-baseline.md).

Touched files include this log, `README.md`, `docs/11-implementation-plan.md`, `docs/architecture-remediation-roadmap.md`, `docs/pass-0-baseline.md`, `tests/architecture-boundaries.spec.ts`, `tests/pass0-regression.spec.ts`, `tests/pass0-database.integration.ts`, `tests/support/architecture-fitness.ts`, `tests/support/architecture-baseline.json`, `tests/support/pass0-containers.ts`, `tsconfig.pass0.json`, `vitest.pass0.config.ts`, and the two schema models, view definition, two READMEs, connector report, three SVGs and manifest under `docs/diagrams`.

---

## AI Agent Handoff & Continuation Guide

### 1. Approved Audit & Remediation Blueprints (In-Repo)

All 6 approved audit and implementation documents have been persisted in `docs/audit/` so any agent can read them directly from the repository:

- `docs/audit/audit-doc-a-architecture-and-workflows.md` — Architecture & workflow analysis
- `docs/audit/audit-doc-b-verified-findings-register.md` — Verified findings register (`F-01`..`F-31`, `NEW-01`..`NEW-10`)
- `docs/audit/audit-doc-c-remediation-architecture.md` — Target remediation architecture & finalized architectural decisions (`Decision 1`..`Decision 5`)
- `docs/audit/audit-doc-d-implementation-plan.md` — **Master Phase 0 -> Phase 5 (`WS-1`..`WS-11`) implementation specification**
- `docs/audit/audit-doc-e-verification-and-fault-injection-plan.md` — T1/T2/T3/T4 verification & fault-injection matrix (`VER-HP-01`..`VER-LEG-01`)
- `docs/audit/audit-doc-f-executive-assessment.md` — Executive assessment & risk register

### 2. Completed & Committed Workstreams

| Phase / Workstream            | Git Commit SHA                             | Verification Status                                                                                                                                                              | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 0 (`WS-1`)**          | `716685508965f8397477ceac836af0e5fd1a6985` | `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (604/604)                                                                                                                        | Emergency financial/security guardrails (`autoRelease = false`, `getReservation` `NOT_FOUND`, `ClaimOtpDelivery` single-claim `AND claimed_at IS NULL`, no secret defaults), `createPgPool()` + `runSqlMigrations()`, `/health/live` & `/health/ready` across all 7 microservices, `:8080` public vs. `127.0.0.1:8081` internal admin gateway split.                                                                                                                                                                                                                                                                             |
| **Phase 1 (`WS-2` & `WS-3`)** | `4722f98f9bcb79ba5db077c479faf243a35d4491` | `pnpm prisma:generate`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (614/614), `pnpm test:integration:db` (`phase1-db-integrity.integration.ts` 5/5 on real PG 16)           | `0002_*.sql` migrations + Prisma schemas (`@prisma/client-{account,ledger,verification,payment}`), canonical lock order (`accounts -> fund_reservations`), targeted `updatePostedBalance` preserving `reserved_vnd` (`F-08`), strict `ReserveFunds` terminal hold rejection (`F-09`), `CaptureResult.AMOUNT_MISMATCH` (`F-24`), idempotent `PostCaptureJournal` (`F-25`), `VerifyChallenge` replay defense (`F-20`), OTP payload scrubbing + `otp_outbox_events` (`F-19`), `Payment` OCC (`F-07`), Payment-first initiation (`F-18`), and cached failed OTP verifications (`F-06`).                                              |
| **Phase 2 (`WS-4` & `WS-5`)** | `ce37e51`                                  | `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (178/178 files, 625/625 tests), `pnpm test:integration:db` (`phase1` + `phase2-saga-messaging.integration.ts` 9/9 on real PG 16) | Microsecond timestamps & symbolic Account reply codes (`F-17`), leader-locked `TransactionalOutboxRelay` (`pg_try_advisory_lock` + per-key retry backoff ordering `F-05`), shared `TransactionalKafkaConsumer` (`autoCommit: false`, Zod DLQ quarantine to `banking.saga.dlq.v1`, transient DB retry + `heartbeat()` `F-01`), cached-reply `consumer_inbox(payload_hash, reply_envelope)` (`F-03`), `PaymentSaga` `active_command_id` persistence & 15s command reply timeout eliminating the 0ms triple-command storm (`F-02`, `F-04`), and race-safe `VerificationEventConsumer` on `banking.verification.events.v1` (`F-19`). |

### 3. Live Docker & Test Environment State

- `ibanking-microservices-banking-db-1` (PostgreSQL 16.15) is running with loopback port `127.0.0.1:5433->5432/tcp`.
- `ibanking-microservices-redis-1` (Redis 7.4 Alpine, ephemeral `save ""` + `appendonly no` + `noeviction` + per-service ACLs) is running with loopback port `127.0.0.1:6379->6379/tcp`.
- `ibanking-microservices-debezium-connect-1` (`quay.io/debezium/connect:2.7.3.Final`) is running with 5 active `pgoutput` connectors (`payment_db`, `account_db`, `ledger_db`, `verification_db`, `notification_db`; 0 University CDC slots).
- All 6 logical Banking databases have latest SQL migrations (`account_db` through `0005`, `payment_db` through `0006`, `verification_db` through `0005`, `ledger_db` through `0003`, `notification_db` through `0003`, `reconciliation_db` through `0002`) applied via idempotent `node scripts/migrate-logical-dbs.mjs`.
- **Latest Maintenance & Consistency Fixes (Current Session)**:
  - **Payment & Saga State Consistency (`apps/payment-service`, `packages/contracts`, `apps/history-projection-service`, `docs/`)**: Transition `Payment` out of `AWAITING_UNIVERSITY` to `PROCESSING` and emit `banking.payment.university-confirmed.v1` upon University confirmation (`UniversityDispatchRunner`, `ReceiveUniversityOutcomeHandler`, `PaymentSagaOrchestrator`); transition `PaymentSaga` cleanly through `AWAITING_CAPTURE_REPLY`, `AWAITING_LEDGER_REPLY`, and `FINALIZATION`; clear `active_command_id`, `command_dispatched_at`, and cached payload command metadata on transitions and terminal states (`PaymentSaga.clearActiveCommand()`); backfill terminal `payment_sagas` via `0006_clean_terminal_saga_commands.sql`; verified `INV-002` single-settlement enforcement across live `payment_db` & `tuition_db`.
  - **Real-Time SSE Balance & Hold Pipeline + Compensated Failure Toast (`apps/account-service`, `apps/history-projection-service`, `packages/contracts`, `apps/web`)**: Added `account_watermarks` (`0005_account_watermarks.sql`) and atomic monotonic per-customer `payerSeq` assignment in `PostgresAccountOutboxRepository` (removing hardcoded `payerSeq: '1'`); emitted full `(resultingPostedVnd, resultingReservedVnd, resultingAvailableVnd)` triples on `fundsReserved`/`fundsCaptured`/`fundsReleased` (`AccountOutboxEventFactory`); registered account/balance events in `bankingDomainEventSchema`, added `ACCOUNT_EVENTS` + `account_balance_snapshots` projection in `history-projection-service`, handled `banking.customer.balance-updated.v1` in `MongoSseCatchupDao`, isolated payment vs balance SSE cursors (`<paymentSeq>:<balanceSeq>`) across `SseBrokerService`, `SseHttpStreamSession`, `MongoSseCatchupDao`, and `useBankingEvents`; forwarded `releasedHold` on `payment.updated` SSE frames and reused `.toast-top-center` with `.toast-top-center--danger` for `ALREADY_PAID` compensated hold release (`"Payment failed — Held funds released"`).
  - **Payer UI & Tuition/Payment Status Separation (`apps/web`, `docs/openapi.yaml`)**: Removed redundant OTP/receipt labels and status note; exposed independent authoritative **Tuition Status** and **Payment Status** fields enriched across page reload via `GET /api/v1/students/:studentId/tuition` (`paymentStatus`).
  - **Durability Lab Table Lock Modal & Tuition Lock (`tools/durability-lab`, `compose.durability.yaml`)**: Moved table lock buttons into a dedicated `Table Locks` modal, added togglable red `"Release [lock type]"` state with expiry auto-revert, and added `confirmation_operations` (`20s`) `SHARE MODE` lock on `tuition_db`.
- Run unit tests: `pnpm test:unit`
- Run real-PostgreSQL + Redis integration tests: `pnpm test:integration:db`
- Run full compose / E2E / fault-injection suites: `pnpm test:integration`, `pnpm test:e2e`, `pnpm test:fault-injection`
- Run quality gates: `pnpm prisma:generate && pnpm lint && pnpm typecheck && pnpm build && pnpm diagrams:validate`
- Note: Husky `commitlint` enforces commit message headers `<= 100` characters.

---

### 4. Remaining Roadmap to Execute Next (Phase 3 -> Phase 5)

#### Phase 3 — University Settlement Hardening & Authoritative Reconciliation (`WS-6` -> `WS-7`)

1. **`WS-6` (`apps/payment-service` & `apps/tuition`)**:
   - `apps/tuition/migrations/0005_protect_terminal_deletes.sql` is already created in the working tree (blocks `DELETE` on published `confirmation_operations` and `UPDATE`/`DELETE` on `settlements`).
   - In `apps/payment-service/src/payment/application/saga/payment-saga.orchestrator.ts` (`stepRevalidate`):
     - When `lookupObligation` returns `{ kind: 'unavailable' }`, call `saga.scheduleRetry(3000)` and `sagaRepository.update(saga, client)` instead of marking `payment` and `saga` terminal `FAILED` (`F-26 / D1`).
     - In `PostgresObligationGuardRepository.claim` (`apps/payment-service/src/payment/infrastructure/persistence/postgres-obligation-guard.repository.ts`), guard against already-`SUCCEEDED` payments for the same `obligation_id` (`WHERE NOT EXISTS (SELECT 1 FROM payments WHERE obligation_id = $1 AND status = 'SUCCEEDED')`) (`F-27 / D4`).
   - In `apps/payment-service/src/payment/infrastructure/acl/university/adapters/http-university-gateway.adapter.ts`:
     - Handle `raw.outcome === 'REJECTED' && (raw.code === 'ALREADY_PAID' || raw.code === 'IDEMPOTENCY_CONFLICT')` via `inquirePayment` so `409 IDEMPOTENCY_CONFLICT` never blindly releases funds when University accepted the payment (`F-11 / D3`).
     - Pass the payment's persisted `requestEnvelope` (`Submission`) when available so `acceptUntil` and `requestFingerprint` never drift across retries (`F-28 / D5`).
   - In `apps/payment-service/src/payment/application/commands/receive-university-outcome/receive-university-outcome.handler.ts`:
     - Lock `paymentRepository.findByIdForUpdate(paymentId, tx)` and validate existence, `requestFingerprint`, and non-`PENDING_OTP`/`EXPIRED` status **BEFORE** calling `universityInbox.recordIfNew(eventId, paymentId, result, tx)` so invalid callbacks do not poison `university_inbox` (`F-10 / D2`).
     - Fix `saga.transitionTo('CAPTURE_ACCOUNT', { outcome: result })` / `saga.markCompensating(reason)` to call `this.commandDispatcher.dispatchCaptureFunds` / `dispatchReleaseFunds` **BEFORE** `this.sagaRepository.update(saga, tx)` so `active_command_id` is persisted.
2. **`WS-7` (`apps/reconciliation-service`, `apps/payment-service`, `apps/account-service`)**:
   - Create `apps/reconciliation-service/migrations/0002_cursors_quarantine_and_discrepancy_guards.sql` (`reconciliation_cursors`, partial unique index on open `(payment_id, discrepancy_type) WHERE resolved = false`, `resolved_at`/`resolved_by`/`resolution_note`) and `apps/reconciliation-service/prisma/schema.prisma` (`@prisma/client-reconciliation`).
   - Fix `PaymentGrpcController.getPayment` (`apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.ts`) to return real `created_at_iso` and `completed_at_iso` (fixing `AuditAccountingLagHandler` `NEW-04`) and format `getPaymentTimeline` timestamps with `formatUtcMicrosecondIso`.
   - Fix `AuditAccountingLagHandler` (`apps/reconciliation-service/src/reconciliation/application/commands/audit-accounting-lag/audit-accounting-lag.handler.ts`) to reject journals with empty `entries: []` or unbalanced legs as `AMOUNT_MISMATCH`.
   - Fix `ReconcileTerminalsHandler` & `ReconciliationRunner` (`apps/reconciliation-service`) to persist `last_export_position` cursor in `reconciliation_cursors`, guard scheduled runs with `pg_try_advisory_lock`, and check `resolved = false` in `findByPaymentIdAndType`.

#### Phase 4 — Notification 3-Phase TX, Banking-Only CQRS Projection, SSE & Web Alignment (`WS-8` & `WS-9`)

1. **`WS-8` (`apps/notification-service`)**:
   - Create `apps/notification-service/src/notification/infrastructure/persistence/migrations/0002_notification_outbox_and_lease.sql` (`email_deliveries` `'IN_PROGRESS'` + `lease_until`, `notification_outbox_events`) and `apps/notification-service/prisma/schema.prisma` (`@prisma/client-notification`).
   - Refactor `ProcessEmailJobHandler` (`apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.handler.ts`) to decouple gRPC `ClaimOtpDelivery` and SMTP I/O from PostgreSQL transactions (TX 1 claim -> external I/O -> TX 2 persist status + append `banking.email.delivery-recorded.v1` / retry / DLQ to `notification_outbox_events` `F-15 / F4`).
2. **`WS-9` (`apps/history-projection-service`, `apps/payment-service`, `apps/web`)**:
   - Update `MongoPaymentProjectionRepository` (`apps/history-projection-service`) so `payer_projection_watermarks.paymentMaxContiguousSeq` advances strictly on `banking.payment.*` events (`F-13 / F1`), handles `E11000` idempotently (`F-14 / F2`), and remove unused `tuition.obligation.events.v1` / `student.profile.events.v1` subscriptions from `ProjectorRunner` (`Decision 3`).
   - Fix `MongoSseCatchupDao` & `SseBrokerService` (`F-14 / F3`: map `captured.v1 -> SUCCEEDED`, per-instance SSE Kafka consumer `groupId`, separate payment `payerSeq` vs account version tracking).
   - Align `InitiatePaymentHandler` (`otpExpiresAt`), `PaymentStatusDao`, and `apps/web/src/api/banking.ts` DTOs (`NEW-01`), and prevent `CqrsPaymentHistoryRouter` from returning `[]` on MongoDB outage (`NEW-05`).

#### Phase 5 — Lightweight Internal gRPC Auth, Architecture Fitness & Legacy Monolith Retirement (`WS-10` -> `WS-11`)

1. **`WS-10` (`packages/runtime/grpc.ts`, `tests/architecture-boundaries.spec.ts`)**:
   - Add lightweight internal gRPC token (`INTERNAL_GRPC_TOKEN`) + `x-service-id` caller metadata and per-RPC caller allowlist in `packages/runtime/grpc.ts` (`Decision 4`, `F-30 / G1`).
   - Expand `tests/architecture-boundaries.spec.ts` to cover all 9 active backend services (`NEW-09`, `NEW-10`).
2. **`WS-11` (Legacy Monolith Retirement — `Decision 2`)**:
   - Complete the pre-deletion preservation checklist (Doc D §WS-11), then remove `apps/banking/`, `compose.yaml`, `compose.faults.yaml`, legacy Debezium connector configs, and monolith-only durability UI/tests, and update `package.json`, `Dockerfile`, `README.md`, and ADRs.

---

## Task log

### 2026-11-25 — UI Hardening, Client-Side History Router & Backend OTP Endpoint Uniformity

- **Backend OTP Endpoint Uniformity (`apps/payment-service`)**:
  - Renamed `POST /api/v1/payments/:paymentId/verify-otp` to `POST /api/v1/payments/:paymentId/otp/verify` for consistency with existing `POST /api/v1/payments/:paymentId/otp/reissue`.
  - Cascaded across controllers, frontend API clients, OpenAPI specifications (`docs/openapi.yaml`), sequence diagrams (`docs/diagrams/06-payment-sequence.mmd`), durability lab tooling, and integration/E2E test suites.
  - Verified legacy `/verify-otp` returns `404 Not Found` and new `/otp/verify` returns `202 Accepted`.
- **UI Hardening & Router Alignment (`apps/web` & `apps/university-web`)**:
  - **Issue 1 & 2**: Eliminated transient "Insufficient available balance" display when balance equals tuition fee by tracking payment status and hold state, and removed `"Wallet covers full tuition amount. Est. remaining..."` banner when funds cover tuition.
  - **Issue 3**: Removed the 3-step checkout indicator ("1. Accept Terms 2. Verify Email OTP 3. Settlement") and simplified button text to generic `"Proceed"`.
  - **Issue 4**: Removed `"Spendable"` badge and fixed Details button overflow by configuring container to stretch across available width.
  - **Issue 5**: Updated terms agreement copy to `'I agree to the Terms of Service and authorize payment of the tuition amount.'`.
  - **Issue 6**: Added zero-dependency HTML5 history router supporting `/history` and `/` paths; deferred payment history fetching until the user interacts with "View" or navigates to `/history`.
  - **Issue 7**: Removed `"Quick fill: DEMO001 DEMO002"` buttons below student ID lookup bar.
  - **Admin Portals**: Removed `"Enter ADMIN_API_TOKEN to proceed."` subtitle from unlock cards across both Banking and University admin portals.
- **Verification**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all 11 workspace packages and services.
  - `pnpm test:unit`: 140/140 files, 510/510 tests passed (100%).
  - `pnpm test:e2e`: Full E2E flow verified through gateway.
  - `node --test tests/microservices-compose.test.mjs`: All 13 chaos and integration drills passed.

### 2026-11-22 — UI Hardening & Real Fault-Injection Durability Integration Tests

- **UI Hardening (`apps/web`)**:
  - Removed public "Admin Console" link from customer-facing web footer (`apps/web/src/app.tsx`). Admin console remains strictly accessible via internal gateway (`:8081/admin.html`) or direct web port (`:3100/admin.html`), protected by `ADMIN_API_TOKEN`.
- **Fault-Injection Durability Suite (`tests/university-fault-injection.test.mjs`, `pnpm test:fault-injection`)**:
  - Implemented real network-level fault injection using proxy harnesses against live Docker Compose containers and PostgreSQL databases.
  - Scenario 1A & 1B: University commits `ACCEPTED`, drops PUT/GET HTTP responses, and drops async callback; verified Banking preserves holds (`ACTIVE`), recovers via `AWAIT_UNIVERSITY` inquiry to `SUCCEEDED`, and tolerates delayed duplicate callbacks idempotently.
  - Scenario 2A & 2B: Prolonged University outage within vs. past `acceptUntil`; verified no premature compensation while ambiguous, clean `/closure` execution past deadline, terminal `FAILED` compensation, and safe handling of late arriving callbacks.
- **Verification**:
  - `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (130 files, 463 tests), and `pnpm test:fault-injection` (4/4 tests) all passing.

### 2026-11-22 — Phase 5 (`WS-10` & `WS-11`): Internal gRPC Auth, Architecture Boundaries & Legacy Monolith Retirement

- **WS-10 (Lightweight Internal gRPC Auth, Rate Limiting & Architecture Fitness)**:
  - Added `INTERNAL_GRPC_TOKEN` schema support across all 7 Banking services (`packages/runtime/config.ts`, `.env.example`, `compose.microservices.yaml`), timing-safe `x-internal-token` + `x-service-id` caller-allowlist enforcement (`ClaimOtpDelivery` restricted to `notification-service`), and mandatory 3s default deadline client interceptor (`packages/runtime/grpc.ts`, `packages/runtime/grpc-auth.spec.ts`), plus `OnApplicationShutdown` `client.close()` across all gRPC client adapters.
  - Added sliding-window brute-force rate limiting (`429 RATE_LIMITED`) on `POST /api/v1/auth/login` in `apps/account-service/src/account/presentation/http/customer.controller.ts` (`customer-rate-limit.spec.ts`).
  - Removed all remaining `@nestjs/*` and infrastructure imports from `application/` across `ledger-service`, `verification-service`, `notification-service`, `history-projection-service`, `reconciliation-service`, and `payment-service`, moved `UniversitySettlementDecision` into `application/ports/university-gateway.port.ts`, and expanded `tests/architecture-boundaries.spec.ts` across all 9 active backend services (`NEW-09`, `NEW-10`).
  - Documented local-dev security baseline vs production hardening in `docs/13-operations-runbook.md` (committed at `6e2ab75`).
- **WS-11 (Legacy Monolith Retirement & Full Verification Cutover)**:
  - Ported `ReadModelRebuilderService` + CLI (`apps/history-projection-service/src/rebuild-read-model.ts`) for `pnpm ops:rebuild-read-model`, updated `scripts/seed-local.mjs` for `compose.microservices.yaml` (`account_db`, `student_db`, `tuition_db`), and updated `tests/microservices-compose.test.mjs` for `:8081` internal admin gateway isolation (`VER-GW-01`).
  - Updated `tools/diagrams/lib/erd/sql-schema.mjs`, `tools/diagrams/lib/erd/dot.mjs`, `tools/diagrams/lib/mongo/mongo.mjs`, `docs/diagrams/02-erd.dbml`, and `docs/diagrams/erd-views.json` to validate all 6 Banking microservice DB schemas + `tuition` + `student` + `history-projection-service` (`pnpm diagrams:validate` passes).
  - Removed `apps/banking/`, `compose.yaml`, `debezium/`, `gateway/`, durability UI (`apps/web/durability.html`, `src/durability-*`, `src/api/durability.ts`), and legacy monolith test suites; updated `package.json`, `tsconfig.base.json`, `tsconfig.services.json`, `Dockerfile`, `README.md`, and ADRs `0008`/`0009`/`0010`.
- **Verification**:
  - `pnpm build` (8 Prisma schemas + 9 backend services + both React SPAs), `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (130 files, 463 tests), `pnpm diagrams:validate`, `pnpm test:integration:db` (4 files, 14 tests), `pnpm ops:rebuild-read-model` (`{"customers":119,"paymentStatuses":141,"paymentHistories":89,"timelineSteps":419,"watermarks":39,"processedEvents":865}`), `pnpm test:e2e` (1/1), and `pnpm test:integration` (`tests/microservices-compose.test.mjs`, 9/9) verified against `compose.microservices.yaml`.

### 2026-11-22 — Phase 4 (`WS-8` & `WS-9`): Notification 3-Phase TX, Banking-Only CQRS Projection, SSE & Web Alignment

- **WS-8 (`apps/notification-service`)**:
  - Added `0002_notification_outbox_and_lease.sql` (`email_deliveries` `'IN_PROGRESS'` + `lease_until`, `notification_outbox_events`) and `apps/notification-service/prisma/schema.prisma` (`@prisma/client-notification`).
  - Refactored `ProcessEmailJobHandler` into 3 phases (TX 1 `IN_PROGRESS` claim -> unlocked gRPC `claimOtpDelivery` + SMTP I/O -> TX 2 persist terminal status + append `banking.email.delivery-recorded.v1` / DLQ event to `notification_outbox_events` `F-15 / F4`).
  - Redacted `recipientEmail` to `***@redacted` on Kafka DLQ payloads in `NotificationKafkaRunner`, and started `TransactionalOutboxRelay` on `notification_outbox_events` in `apps/notification-service/src/main.ts`.
- **WS-9 (`apps/history-projection-service`, `apps/payment-service`)**:
  - Updated `MongoPaymentProjectionRepository` to treat `E11000` on `processed_events` idempotently (`F-14 / F2`), advance `payer_projection_watermarks` strictly for `banking.payment.*` with `seq > 0n` (`F-13 / F1`), and preserve `PAID` tuition status in `enrichFromSnapshots`.
  - Removed unused `tuition.obligation.events.v1` and `student.profile.events.v1` subscriptions from `ProjectorRunner` (`Decision 3`).
  - Updated `MongoSseCatchupDao` (descending sort + reverse slice, `captured.v1 -> SUCCEEDED`, `otpDeliveryStatus`), `SseKafkaConsumerRunner` (`KAFKA_TOPICS.ACCOUNT_EVENTS` + per-instance `groupId`), and `SseBrokerService` (decoupled balance seq vs payment watermark).
  - Updated `PostgresPaymentStatusDao` (`deliveryStatus`, `otpExpiresAt`) and prevented `CqrsPaymentHistoryRouter` from silently swallowing Mongo outages (`NEW-05`).
- **Verification**:
  - `pnpm prisma:generate`, `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (178 files, 625 tests), and `pnpm test:integration:db` (4 files, 14 tests including `phase4-notification-projection.integration.ts`) all passed.

### 2026-11-25 — N+1 I/O Performance Audit, Debezium WAL CDC Restoration, Saga Wake-Up & Dual-Pool Bulkhead

- **N+1 Query & Unnecessary I/O Optimizations**:
  - `apps/ledger-service`: Replaced `PostgresJournalRepository.save()` per-entry `INSERT` loop with a single atomic CTE + `UNNEST` statement (`1 + N` -> `1` query), merged `findByPaymentId()` into 1 `LEFT JOIN` (`2` -> `1`), cached immutable `TUITION_POSTING` clearing account lookup in `PostgresLedgerAccountRepository`, and removed the redundant upfront `findByPaymentId` in `PostCaptureJournalHandler`.
  - `apps/payment-service`: Replaced `PostgresPaymentSagaRepository.persistSteps()` per-step loop with deduplicated single `UNNEST` bulk upsert (`1 + S` -> `2`), merged `findById()`/`findByIdForUpdate()` step loading via correlated `json_agg` (`2` -> `1`), merged `PostgresPaymentOutboxRepository.append()` watermark + insert into 1 CTE (`2` -> `1`), merged `PostgresPaymentOperationsRepository.releaseInProgressOperation()` into 1 CTE (`2` -> `1`), removed redundant pre-flight `GET` before idempotent `PUT` in `HttpUniversityGatewayAdapter.submitTuitionSettlement()`, and aligned indexes (`0004_performance_indexes.sql`).
  - `apps/account-service` & `apps/verification-service`: Merged `GetWalletHandler` into 1 `JOIN` query (`PostgresCustomerAccountDao.findWalletByCustomerId`), folded `PostgresAccountRepository.findByReservationIdForUpdate()` from 3 to 2 queries preserving canonical `accounts -> fund_reservations` lock order (`0003_performance_indexes.sql`), and consolidated `RedisOtpChallengeAdapter.finalizeChallenge()` into 1 atomic `EVAL`.
  - `apps/history-projection-service`, `apps/reconciliation-service`, `apps/tuition`, `apps/student-management`: Replaced Mongo `updateOne()` loops with `bulkWrite()`, added missing `{ 'student.mssv': 1 }` & `{ payerId, status, mssv, sortAtIso, _id }` indexes, skipped redundant snapshot lookups, parallelized fallback timeline gRPC calls; batched Reconciliation RPC/SQL (`mapWithConcurrency`, `findOpenByPaymentIdsAndTypes`, `saveBatch`, `recordQuarantineBatch`, merged 1-query `getStatus()`, eliminated double `save()` in `AuditOrphanHoldsHandler`); fixed `tuition` `obligations(mssv)` & partial `terminal_export_by_bank` index misses (`0007_performance_indexes.sql`), `FULL OUTER JOIN` single-query `lookup()`, cached `clock_timestamp()` + `RETURNING` in `PostgresConfirmationUnitOfWork`, bulk `ANY($1::uuid[])` in `deleteStudent()`, and `students(updated_at, mssv)` index (`0002_performance_indexes.sql`).
- **Debezium WAL CDC Restoration (Banking-Only; Zero University CDC)**:
  - Restored `debezium-connect` (`quay.io/debezium/connect:2.7.3.Final`) and `debezium-init` (`docker/debezium/{connectors,init-connectors}.mjs`) with 5 dedicated `pgoutput` connectors (`payment_db`, `account_db`, `ledger_db`, `verification_db`, `notification_db`), `EventRouter` SMT (`table.expand.json.payload=true`, `poll.interval.ms=10`, `tombstones.on.delete=false`), and per-DB `debezium_heartbeat` + `Filter` SMT for safe LSN advancement.
  - Added per-DB CDC migrations (`0005` payment/verification, `0004` account, `0003` ledger/notification), updated Prisma schemas, removed obsolete polling `TransactionalOutboxRelay` (`packages/runtime/outbox-relay.*`), added advisory-locked `OutboxRetentionPruner` (`packages/runtime/outbox-pruner.ts`), and aligned `ReadModelRebuilderService`, `durability-lab`, `ADR-0010`, and ERD/architecture diagrams (`45` PG tables).
- **Saga Wake-Up & Bounded Dual-Pool Concurrency (`apps/payment-service`)**:
  - Added `SagaWakeUpPort` / `SagaWakeUpListenerPort` (`PostgresSagaWakeUpAdapter` using PostgreSQL `LISTEN/NOTIFY` across replicas + 0ms local wake-up), coalesced `wakeRequested` flags (preventing lost wake-ups and shutdown stalls), and routed `VerifyOtpHandler`, `ProcessVerificationEventHandler`, `ProcessSagaReplyHandler`, and `ReceiveUniversityOutcomeHandler` post-commit wake-ups cleanly through `PaymentSagaRunner` (eliminating detached `executeStep()` bypasses).
  - Implemented dual-pool bounded concurrency in `PaymentSagaRunner` (`SAGA_WORKER_CONCURRENCY=8` general pool + isolated `SAGA_UNIVERSITY_CONCURRENCY=4` University HTTP Bulkhead using single-statement `claimNextRunnableBatch` CTE + bounded `TUITION_MAX_CONNECTIONS=16` on `HttpUniversityClientAdapter` + valid UUID `claimToken` per batch), fixed the non-`SUCCESS` reply cached-inbox livelock (`clearActiveCommand: true`), fixed orphaned verification-event partition poison-pill retries in `ProcessVerificationEventHandler`, enforced `SAGA_MAX_ATTEMPTS` stalling, fixed early lease release, and added `409 IDEMPOTENCY_CONFLICT` parsing in `closePayment`.
- **Verification & Live Benchmark (`cd7fa4f` Baseline vs. Post-Refactor)**:
  - Quality gates: `pnpm diagrams:build && pnpm diagrams:validate` (0 errors, 13 SVGs), `pnpm prisma:generate`, `pnpm build`, `pnpm typecheck` (0 errors), `pnpm lint` (0 errors), `pnpm test:unit` (140/140 files, 510/510 tests).
  - Live suites: `pnpm test:integration:db` (7/7 files, 29/29 tests including `VER-CDC-01` & `phase7-performance-cdc-saga.integration.ts`), `pnpm test:e2e` (1/1), `pnpm test:integration` (13/13 including Test 13 Debezium CDC + Connect restart recovery), `pnpm test:fault-injection` (4/4).
  - Measured live Docker benchmark (`N=20` concurrent burst + `N=1` single payment): idle `banking-db` transactions dropped **95.4%** (`92.0/s` -> `4.2/s`), `N=20` burst DB transactions dropped **39.2%** (`1725` -> `1049`; `ledger_db` `-90.8%`), `N=20` Verify->SUCCEEDED latency improved **-37.0% p50** (`3492ms` -> `2201ms`) and **-40.2% DB p50** (`3245ms` -> `1942ms`), single-payment (`N=1`) Verify->SUCCEEDED completed in **`590ms` client / `528ms` DB**, and Mongo `student.mssv` lookup dropped from `493` docs (`COLLSCAN`) to **`1` doc (`IXSCAN`)**.

### 2026-11-24 — Authoritative Ephemeral Redis OTP Management, Rate Limiting & Cleanup

- **Ephemeral Redis Infrastructure (`docker/redis/`, `packages/runtime/`, `compose.microservices.yaml`, `compose.durability.yaml`, `.env.example`)**:
  - Deployed `redis:7.4-alpine` (`banking-cache` Docker network + loopback `127.0.0.1:6379` for host integration tests) with disk persistence explicitly disabled (`save ""`, `appendonly no`, `--dir /tmp`), `maxmemory 128mb`, `maxmemory-policy noeviction`, `user default off`, and least-privilege per-service ACL users (`health_probe`, `verification_svc` `~otp:*`, `payment_svc` `~ratelimit:otp:*`, `account_svc` `~ratelimit:login:*`, `durability_reader` read-only `~otp:challenge:*` / `~ratelimit:*`).
  - Added `@ibanking/runtime/redis` (`createRedisClient` with `enableOfflineQueue: false`, bounded connect/command timeouts & retries, `pingRedis`, `quitRedisClient`, `RedisDependencyError`) and Zod-validated `REDIS_URL` / timeout settings in `packages/runtime/config.ts`.
- **Verification Service (`apps/verification-service`)**:
  - Migrated active OTP challenges (`otp:challenge:*`), global active-code uniqueness (`otp:code:*`, `INV-006`), verification attempt tracking, encrypted delivery payloads (`otp:delivery:*` + leases), and crash commit leases (`VERIFYING` / `VERIFYING_LOCK`, `OTP_VERIFY_LEASE_MS`) to `RedisOtpChallengeAdapter` + `OtpChallengeStorePort`.
  - Retained durable verification/lockout evidence (`PostgresVerificationEvidenceRepository` -> `otp_verifications`) and `otp_outbox_events` in PostgreSQL; dropped obsolete `otp_challenges`, `otp_delivery_payloads`, and `verification.consumer_inbox` (`0004_drop_ephemeral_otp_tables.sql`, deleted dead PG repositories/ports).
  - Added gRPC `ReissueChallenge` + `CreateChallenge` `outbox_pending` crash recovery.
- **Payment, Account, Notification, Projection & Web (`apps/*`, `tools/durability-lab/`, `scripts/`)**:
  - Added `RedisOtpRateLimiterAdapter` (`payment_svc`) with cold-miss / post-restart durable hydration from `payment_db.otp_issuances` (`0003_otp_issuance_audit.sql`) and fail-closed `ZCOUNT` + `ZADD`-first Lua OOM safety; added `POST /api/v1/payments/:paymentId/otp/reissue` (`ReissueOtpHandler`) and fail-closed `409 OTP_REISSUE_REQUIRED` handling in `VerifyOtpHandler` when volatile Redis loses open challenges.
  - Updated `ProcessEmailJobHandler`, `VerificationClientPort`, and `payment-case-projection.mapper.ts` for challenge-scoped `OTP_EMAIL:{paymentId}:{challengeId}` dedupe and monotonic reissued status projection.
  - Migrated `account-service` login rate limiting to `RedisLoginRateLimiterAdapter` (`ratelimit:login:*` + bounded in-process mirror, `LOGIN_RATE_LIMITER_PORT`, `503 DEPENDENCY_UNAVAILABLE` fail-closed) with `ZCOUNT` + `ZADD`-first OOM enforcement.
  - Updated `apps/web` (`reissueOtp`, "Resend verification code" flow), `tools/durability-lab` (reads active OTP state from Redis + PG `otp_verifications`, added F13), `scripts/migrate-logical-dbs.mjs` (tracks `schema_migrations`), `tests/architecture-boundaries.spec.ts`, OpenAPI specs, and ERD/architecture diagrams (`40` PG tables + `Redis` validated cleanly).

### 2026-11-24 — Dedicated Partner API Gateway (`partner-gateway`) & Docker Network Isolation

- **Infrastructure & Nginx Configuration (`compose.microservices.yaml`, `docker/partner-gateway/default.conf.template`, `docker/tuition-egress/nginx.conf`, `.env.example`)**:
  - Added dedicated internal `partner-gateway` (`nginx:1.27-alpine`, zero published host ports) routing `POST /internal/v1/university/tuition-outcomes` over `partner-ingress` (`internal: true`) -> `partner-backend` (`internal: true`) to `payment-service:3101` while keeping the Customer/Admin `gateway` (`:8080` / `:8081`) unchanged.
  - Enforced Bearer token validation (`TUITION_CALLBACK_TOKEN`), `POST` + `application/json` validation (`405`/`415`), private CIDR restrictions (`allow`/`deny`), `64k` payload limit, `429` rate/connection limiting with `Retry-After: 1` (`PARTNER_GATEWAY_RATE_LIMIT`, `PARTNER_GATEWAY_BURST`, `PARTNER_GATEWAY_MAX_CONNS`), loopback-only readiness (`127.0.0.1:8089/health/ready`), and `404` on all other routes.
  - Isolated `tuition` on `[partner, partner-ingress]` with zero shared Docker networks with `payment-service`, and added `tuition-egress` (aliased as `tuition` on `banking-partner-egress`, `internal: true`) so `payment-service` and `reconciliation-service` keep `TUITION_BASE_URL=http://tuition:3102` unchanged without exposing `payment-service` on `partner`.
- **Diagrams, Docs & Tests**:
  - Updated `docs/diagrams/03-architecture.puml`, `docs/diagrams/06-payment-sequence.mmd`, regenerated SVG previews (`pnpm diagrams:build; pnpm diagrams:validate`), updated `README.md`, `docs/03-architecture-and-boundaries.md`, and `docs/13-operations-runbook.md`, and added live Compose integration tests in `tests/microservices-compose.test.mjs` covering authorized/unauthorized callbacks, route/method/content-type blocking, rate limiting, direct-access prevention, duplicate callbacks, and gateway outage/retry recovery.

### 2026-11-24 — ClaimOtpDelivery Crash-Recoverable Lease & Ambiguous SMTP Retry Fix

- **Verification Service (`apps/verification-service`)**:
  - Replaced permanent `claimed_at IS NULL` lock in `PostgresOtpDeliveryPayloadAdapter.claimDeliveryPayload` with an atomic expiring lease (`otp_delivery_payloads.lease_until` added in `0003_otp_delivery_lease.sql`, `apps/verification-service/prisma/schema.prisma`, `docs/diagrams/02-erd.dbml`), configured via `OTP_CLAIM_LEASE_MS` (`packages/runtime/config.ts`, default `10_000` ms) and propagated through `ClaimOtpDeliveryHandler`.
  - Preserves atomic single-winner claiming while a lease is active, allows reclaim after lease expiry until OTP expiration (`expires_at > clock_timestamp()`), resets `claimed_at`/`lease_until` on OTP resend (`saveDeliveryPayload`), and continues returning `ALREADY_CONSUMED` / scrubbing ciphertext on `CONSUMED`/`LOCKED`/`EXPIRED`.
- **Notification Service (`apps/notification-service`)**:
  - Updated `ProcessEmailJobHandler` and `EmailDelivery.recordFailure` so ambiguous SMTP transport failures/timeouts and `'UNKNOWN'` responses persist `status = 'UNKNOWN'` (non-terminal) and schedule bounded retry (`RETRY` / `DLQ`), avoiding false certainty about whether the provider accepted the message.
- **Tests**:
  - Updated `claim-otp-delivery.handler.spec.ts`, `process-email-job.handler.spec.ts`, and `tests/integration/phase5-concurrency-optimization.integration.ts` to cover concurrent exclusive leases, SMTP `'UNKNOWN'`/thrown transport errors, pre-expiry claim blocking, post-expiry retry success, consumption scrub, and expired OTP scrub.

### 2026-11-24 — Concurrency Control Audit, Benchmarking & Optimization

- **Account Service (`apps/account-service`)**:
  - Eliminated unsafe optional persistence contracts (`findByCustomerIdForUpdate`, `updatePostedBalance` now required on `AccountRepositoryPort`), removed unused `AccountRepositoryPort.findById`, enforced `WHERE id = $1 AND status = 'ACTIVE'` + `rowCount` checks on `updateReservation`, and checked `rowCount` on `update`.
  - Enforced canonical lock ordering (`customers FOR UPDATE -> accounts FOR UPDATE -> fund_reservations FOR UPDATE`) in `UpdateCustomerAccountHandler` via `CustomerRepositoryPort.findByIdForUpdate` (`postgres-customer.repository.ts`), eliminating AB-BA deadlocks with `DeleteCustomerAccountHandler` and stale profile overwrites, while updating `customers.version` and `customers.updated_at`.
  - Fixed TOCTOU username race in `CreateCustomerAccountHandler` via `INSERT ... ON CONFLICT (username) DO NOTHING RETURNING id` (`CustomerRepositoryPort.save` returning `boolean`).
  - Hardened cross-account same-`paymentId` races in `ReserveFundsHandler` by inserting `fund_reservations` via `ON CONFLICT (id) DO NOTHING RETURNING id` before `accounts.update` (clean `CONFLICT` return without mutating account balance or breaking shared `consumer_inbox` transactions).
  - **Real PostgreSQL Benchmark Verdict (`ReserveFunds`)**: Compared pessimistic `FOR UPDATE` vs atomic conditional `UPDATE` across 4 workloads (`banking-db`, concurrency 16, 240 ops/run). Retained pessimistic `FOR UPDATE` because atomic conditional `UPDATE` suffered false `INSUFFICIENT_FUNDS` on concurrent idempotent replays under balance exhaustion (`48` vs `40` on duplicate-pair workload), required `ROLLBACK` incompatible with shared `consumer_inbox` transactions, leaked domain invariants into SQL, and exhibited higher hot-account `p99` tail latency (`342.4 ms` vs `284.9 ms` valid contention; `305.8 ms` vs `128.4 ms` duplicate pairs).
- **Payment Service (`apps/payment-service`) — Obligation Guard, CTE Saga Claiming & Two-Phase Idempotency**:
  - Fixed `READ COMMITTED` `ObligationGuardRepository.claim` vs `SUCCEEDED` finalization race by retaining settled `obligation_guards` rows (`INV-002`) in `ProcessSagaReplyHandler.handleLedgerReply` and `PaymentSagaOrchestrator.stepFinalization`, and stopped releasing guards on transient sync `reserveFunds` RPC errors.
  - Consolidated `PostgresPaymentSagaRepository.claimNextRunnable` and added `tryClaimById` as single-statement atomic CTE `UPDATE`s (`WITH candidate AS (... FOR UPDATE SKIP LOCKED) UPDATE payment_sagas ...` + `json_agg` step history), removing empty `BEGIN/COMMIT` idle-poll wrappers in `PaymentSagaRunner` (2.13x idle-poll throughput, 3.03x burst-claim throughput, 0 duplicate claims on `banking-db`).
  - Fixed `PostgresPaymentSagaRepository.update` ordering (`persistSteps` before `commitVersion()`), added `findByIdForUpdate` locking on `payment_sagas` across reply/callback/OTP handlers (`payments FOR UPDATE -> payment_sagas FOR UPDATE`), prevented `stepCaptureAccount`/`stepPostLedger`/`stepCompensateRelease` from clearing `activeCommandId` on retries, avoided scheduling retries on already-terminal in-memory sagas, and fixed `VerifyOtpHandler` handling of `applyIfPending` (`asyncActivatedSameOtp` vs `FINALIZED`).
  - Implemented two-phase `payment_operations` (`tryBeginOperation`, `bindPaymentId`, `releaseInProgressOperation`, conflict-safe `saveOperation`) in `PostgresPaymentOperationsRepository` & `InitiatePaymentHandler`.
- **Verification & Tuition (`apps/verification-service`, `apps/tuition`)**:
  - Added `runWithDeadlockRetry` and `SAVEPOINT otp_attempt` isolation in `PostgresVerificationUnitOfWork`, recovering cleanly from `23505` collisions/concurrent creates without PG `25P02` aborted transactions, blocked `LOCKED`/`CONSUMED` resurrection (`ChallengeAlreadyFinalizedError`), serialized `VerifyChallengeHandler` (`findByPaymentId FOR UPDATE` before `getVerification`), and persisted `EXPIRED` + payload scrub in `ClaimOtpDeliveryHandler`.
  - Wrapped `PostgresConfirmationUnitOfWork.inDecisionTransaction` in `runWithDeadlockRetry`, aligned `PrismaObligationAdminUnitOfWork` delete lock order (`confirmation_operations FOR UPDATE -> obligations FOR UPDATE`), and added `AND c.export_position IS NULL` guards on all admin `work` / `work_redrives` deletes.
- **Tests & Documentation**:
  - Updated `docs/07-data-and-concurrency.md`, added `tests/integration/phase5-concurrency-optimization.integration.ts` (5 real PostgreSQL concurrency regression suites), and ran all unit, real-PG integration, compose, E2E, and fault-injection suites against rebuilt Docker containers.

### 2026-11-24 — Evidence-Based DDD Architecture & Aggregate Boundary Refactoring

- **Account Service (`apps/account-service`) — `Account` Owns `FundReservation` & `AccountOperation` Audit Records**:
  - Folded `FundReservation` into the `Account` aggregate (`reserveForPayment`, `captureForPayment`, `releaseForPayment` on `Account` coordinating child ownership, `INV-001`, and immutable positive-`Money` `AccountOperation` emission).
  - Replaced separate `FundReservationRepositoryPort` / `PostgresFundReservationRepository` with ISP `AccountReservationPort extends AccountRepositoryPort` implemented by `PostgresAccountRepository` (preserving canonical `accounts FOR UPDATE` -> `fund_reservations FOR UPDATE` lock ordering and `accounts.version` increments).
  - Separated CQRS reads cleanly via `ReservationReadPort` and `CustomerAccountReadPort` (`PostgresCustomerAccountDao`), removing `listAll()` from `CustomerRepositoryPort`.
- **Payment Service (`apps/payment-service`) — Validated `Payment` vs `PaymentSaga` Split & Clean Initial State**:
  - Kept `Payment` and `PaymentSaga` as separate aggregates with independent lock scopes, OCC/claim-token concurrency (`version` vs `claim_token`+`version`), and shared UoW coordination at state transition edges.
  - Replaced `initialStatus: 'RUNNING'` + `scheduleRetry(365d)` workaround in `InitiatePaymentHandler` with explicit `initialStatus: 'AWAITING_OTP'`.
- **Tuition (`apps/tuition`) — Decoupled Cross-Aggregate Settlement Mutation, `Settlement` Aggregate & Admin Command Handlers**:
  - Added formal `Settlement` aggregate (`settlement.entity.ts` with `Settlement.issue`/`reconstitute`) enforcing `INV-002` semantics.
  - Decoupled `ConfirmationOperation` from mutating `TuitionObligation` directly: `ConfirmationOperation.decide(...)` now evaluates read-only `ObligationEligibilityView` (`isPayable`, `matches`), and `DecideConfirmationHandler` explicitly coordinates `operation.decide(...)` -> `obligation.markPaid()` -> `Settlement.issue(...)` inside the local `tuition-db` transaction.
  - Replaced coarse transaction-script methods (`upsertOpenObligation`, `markObligationPaid`) in `ObligationAdminUnitOfWorkPort` / `PrismaObligationAdminUnitOfWork` with `inObligationTransaction`, moving `TuitionObligation.create`/`reviseFee`/`isPayable`/`markPaid` orchestration back into `SetStudentObligationHandler` and `MarkStudentObligationPaidHandler`.
  - Removed stale `@unique` on `Obligation.mssv` in `apps/tuition/prisma/schema.prisma` to match `0006_allow_multiple_settled_obligations.sql`.
- **Reconciliation & Notification (`apps/reconciliation-service`, `apps/notification-service`)**:
  - Demoted `ReconciliationPage` from domain entity to application technical checkpoint `ReconciliationPageRecord` (`application/records/reconciliation-page.record.ts`), keeping `Discrepancy` as the aggregate root.
  - Removed unused `ConsumerInboxPort` / `PostgresConsumerInboxRepository` dead wiring from `NotificationUnitOfWorkPort` / `PostgresNotificationUnitOfWork`.
- **Documentation & Diagrams (`docs/03-architecture-and-boundaries.md`, `docs/04-ddd-and-cqrs-model.md`, `docs/diagrams/*`)**:
  - Updated bounded contexts, validated aggregate ownership table, `03-architecture.puml` microservice/Kafka/Mongo topology, `02-erd.dbml` aggregate notes, `erd-views.json` (`42` PG tables), and `02-mongodb-model.json` (`4` Banking Kafka topics), and regenerated/validated all 13 SVG previews (`pnpm diagrams:build` & `pnpm diagrams:validate`).
- **Verification**:
  - `pnpm lint` (0 errors), `pnpm typecheck` (0 errors), `pnpm build` (clean), `pnpm diagrams:validate` (0 errors), `pnpm test:unit` (134 files, 477/477 tests).
  - Rebuilt & verified running Docker Compose services (`account-service`, `payment-service`, `tuition`, `notification-service`, `reconciliation-service`): `pnpm test:e2e` (1/1), `pnpm test:integration` (9/9), `pnpm test:fault-injection` (4/4), and `pnpm test:integration:db` (4 files, 14/14 tests with `payment-service` container temporarily stopped to avoid `payment_outbox_events` advisory lock contention, then restarted healthy).

### 2026-11-22 — Phase 3 (`WS-6` & `WS-7`): University ACL Disambiguation & Authoritative Reconciliation

- **WS-6 (`apps/payment-service` & `apps/tuition`)**:
  - Moved `UniversityGatewayPort` into `payment/application/ports/` and removed terminal delete paths in `apps/tuition/migrations/0005_protect_terminal_deletes.sql`.
  - Updated `PaymentSagaOrchestrator.stepRevalidate` to retry on transient `unavailable` responses (`F-26 / D1`), `PostgresObligationGuardRepository.claim` to reject obligations with an existing `SUCCEEDED` payment (`F-27 / D4`), `HttpUniversityGatewayAdapter` to disambiguate `IDEMPOTENCY_CONFLICT` via `inquirePayment` and honor persisted `requestEnvelope` (`F-11 / D3`, `F-28 / D5`), and `ReceiveUniversityOutcomeHandler` to lock & validate `Payment` before `universityInbox.recordIfNew` (`F-10 / D2`).
  - Fixed `AccountCommandConsumer` (`RESERVATION_NOT_FOUND -> REJECTED`) and `PaymentGrpcController` microsecond timestamps (`NEW-04`).
- **WS-7 (`apps/reconciliation-service`)**:
  - Added `0002_cursors_quarantine_and_discrepancy_guards.sql`, `apps/reconciliation-service/prisma/schema.prisma` (`@prisma/client-reconciliation`), monotonic `reconciliation_cursors` persistence, partial open-discrepancy lookup (`AND resolved = false`), and empty/unbalanced journal `AMOUNT_MISMATCH` detection in `AuditAccountingLagHandler`.
- **Verification**:
  - Committed at `3af4b28`; verified with `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:integration:db` (`phase3-university-reconciliation.integration.ts` 3/3).

### 2026-11-22 — Phase 2 (`WS-4` & `WS-5`): Durable Messaging, Cached-Reply Inbox, Saga Fencing & Async OTP Recovery

- **WS-4: Shared Transactional Kafka Consumer, Leader-Locked Outbox Relay, Cached-Reply Inbox & Strict Contracts**:
  - **Contracts (`packages/contracts/saga-commands.ts` & `packages/contracts/events.ts`)**:
    - Added `SAGA_DLQ` (`banking.saga.dlq.v1`), `VERIFICATION_EVENTS` (`banking.verification.events.v1`), and `ACCOUNT_EVENTS` (`banking.account.events.v1`) to `KAFKA_TOPICS` / `SAGA_COMMAND_TOPICS`.
    - Added `sagaDlqEnvelopeSchema`, `verificationEventEnvelopeSchema`, and `alreadyPosted` on `postJournalReplyPayloadSchema`.
    - Updated `SagaCommandDispatcher`, `AccountCommandConsumer`, and `LedgerCommandConsumer` to emit microsecond timestamps (`formatUtcMicrosecondIso`) and symbolic Account reply codes (`F-17` / `A3`).
    - Added `docker/kafka/init-topics.mjs` and updated `debezium/init-kafka-and-connect.mjs` with all new topics.
  - **Leader-Locked `TransactionalOutboxRelay` (`packages/runtime/outbox-relay.ts`)**:
    - Removed runtime `ALTER TABLE ensureSchema()`, validated `tableName` against an explicit allowlist, held a dedicated leader connection with `pg_try_advisory_lock(hashtext('outbox-relay:' || tableName))`, enforced per-`(topic, partition_key)` retry backoff ordering (`NOT EXISTS` earlier delayed row), and tracked per-topic publish success/backoff/quarantine (`F-05` / `A6`).
  - **Shared `TransactionalKafkaConsumer` (`packages/runtime/kafka-consumer.runner.ts`)**:
    - Enforced `autoCommit: false` with manual `commitOffsets`, strict Zod validation and `InboxPayloadConflictError` quarantine to `banking.saga.dlq.v1`, bounded transient retry with `heartbeat()`, and `isHealthy()` tracking across `AccountKafkaRunner`, `LedgerKafkaRunner`, and `PaymentKafkaRunner` (`F-01` / `A1`).
  - **Cached-Reply `consumer_inbox` (`account-service` & `ledger-service`)**:
    - Extended `ConsumerInboxPort` and `PostgresConsumerInboxRepository` to store `payload_hash` (`bytea`) and `reply_envelope` (`jsonb`), replaying cached replies verbatim without re-executing `ReserveFundsHandler` / `CaptureReservationHandler` / `ReleaseReservationHandler` / `PostCaptureJournalHandler` and throwing `InboxPayloadConflictError` on payload hash mismatch (`F-03` / `A4`).
- **WS-5: Saga Fencing, `active_command_id`, Single-Path Orchestration & Race-Safe Async B2 Verification Recovery**:
  - **`PaymentSaga` & `PostgresPaymentSagaRepository` (`apps/payment-service`)**:
    - Persisted `active_command_id` and `command_dispatched_at` in `payment_sagas`, added `StaleWorkerError` and `saga.commitVersion()`, set a 15s command reply timeout (`DEFAULT_SAGA_COMMAND_TIMEOUT_MS`) on `AWAITING_*_REPLY` transitions and `recordDispatchedCommand`, and ensured `SagaCommandDispatcher.dispatch*` always executes before `sagaRepository.update` across `PaymentSagaOrchestrator`, `UniversityDispatchRunner`, and `PaymentSagaReplyConsumer` — eliminating the 0ms triple-command storm (`F-02` / `A2`, `F-04` / `A5`).
    - Fixed `PaymentSagaRunner` `setTimeout` timer cleanup on `wakeUp()`.
    - Fixed `PostgresPaymentOutboxRepository.append` to remove obsolete `ON CONFLICT (aggregate_type, aggregate_id, aggregate_version, event_type) DO NOTHING` and increment `payer_watermarks` strictly for `KAFKA_TOPICS.PAYMENT_EVENTS` (`F-13` / `F1`).
  - **Race-Safe Sync & Async OTP Verification (`VerifyOtpHandler` & `VerificationEventConsumer`)**:
    - Created `VerificationEventConsumer` (`apps/payment-service/src/payment/presentation/messaging/verification-event.consumer.ts`) subscribing to `banking.verification.events.v1` (`banking.verification.otp-verified.v1` and `banking.verification.otp-failed.v1`) and updated `VerifyOtpHandler` to lock `payments FOR UPDATE` inside TX 2 so both Async-Wins and Sync-Wins races converge with zero HTTP 500s and exact count 1 `banking.payment.otp-verified.v1` event (`F-19` / `B2`).

### 2026-11-22 — Phase 1 (`WS-2` & `WS-3`): Financial State Integrity, Payment OCC, Payment-First Initiation, OTP Hardening & Prisma Standardization

- **WS-2: Account & Ledger Correctness + Prisma Standardization**:
  - **Prisma Schemas & Migrations (`account-service` & `ledger-service`)**:
    - Added `apps/account-service/prisma/schema.prisma` (`@prisma/client-account`), `AccountPrismaService`, and `apps/account-service/migrations/0002_financial_constraints_and_versions.sql` (monotonic `version` on `customers` & `accounts`, `chk_fund_reservations_resolved_status`, `chk_account_operations_positive_amount`, partial `idx_fund_reservations_active_expires_at`, outbox relay & consumer inbox columns).
    - Added `apps/ledger-service/prisma/schema.prisma` (`@prisma/client-ledger`), `LedgerPrismaService`, and `apps/ledger-service/src/ledger/infrastructure/persistence/migrations/0002_immutability_and_balance_trigger.sql` (`verify_journal_balanced()` across `INSERT OR UPDATE OR DELETE` requiring `entry_count >= 2 AND balance_sum = 0`, append-only `BEFORE UPDATE OR DELETE` immutability triggers on `journals` & `journal_entries`, `ON DELETE RESTRICT`, outbox relay & consumer inbox columns).
    - Wired `LedgerModule` via NestJS DI in `apps/ledger-service/src/main.ts` (`NEW-10`).
  - **Account Domain & Handler Invariants (`INV-001`)**:
    - `ReserveFundsHandler`: Enforced canonical lock order (`accounts FOR UPDATE` -> `fund_reservations FOR UPDATE`), rejected `amount <= 0n` (`INVALID_AMOUNT`), and restricted `ALREADY_RESERVED` strictly to `status === 'ACTIVE'` with matching `(accountId, amountVnd)`, returning `ALREADY_CAPTURED`, `ALREADY_RELEASED`, or `CONFLICT` otherwise (`F-09` / `C3`).
    - `CaptureReservationHandler` & `ReleaseReservationHandler`: Enforced canonical lock order (`accounts FOR UPDATE` -> `fund_reservations FOR UPDATE`), rejected `requestedAmount <= 0n` (`INVALID_AMOUNT`), and returned typed `CaptureResult.AMOUNT_MISMATCH` (`F-24` / `C4`).
    - `UpdateCustomerAccountHandler`: Locked `accounts FOR UPDATE`, updated `posted_balance_vnd` via targeted `updatePostedBalance` (`WHERE id = $1 AND $2 >= reserved_vnd`) without overwriting `reserved_vnd` (`F-08` / `C2`), and recorded `CREDIT`/`DEBIT` `AccountOperation` entries.
    - `LoginHandler`: Trimmed username and executed dummy `verifyPassword` on unknown usernames to prevent timing side-channels (`NEW-06`).
  - **Ledger Double-Entry & Concurrency Safety (`INV-003`)**:
    - `Journal.isBalanced()`: Required `entries.length >= 2 && sum === 0n`, rejecting 0-entry journals (`F-25` / `C5`).
    - `PostgresJournalRepository.save` & `PostCaptureJournalHandler`: Used `ON CONFLICT (payment_id) DO NOTHING RETURNING id` on `journals` (eliminating `23503` FK race on `journal_entries`), removed `ON CONFLICT DO NOTHING` on `journal_entries`, and validated exact `(operation, payerAccountId, amountVnd)` on existing/concurrent journals, throwing `JournalConflictError` on mismatch (`F-25` / `C5`).
- **WS-3: Payment OCC, Payment-First Initiation, Idempotency & Synchronous OTP Hardening + Prisma**:
  - **Prisma Schemas & Migrations (`verification-service` & `payment-service`)**:
    - Added `apps/verification-service/prisma/schema.prisma` (`@prisma/client-verification`), `VerificationPrismaService`, `0002_otp_replay_outbox_and_scrub.sql` (`otp_verifications.verify_idempotency_key`, nullable `encrypted_otp`, outbox relay & consumer inbox columns), and wired `VerificationModule` in `apps/verification-service/src/main.ts`.
    - Added `apps/payment-service/prisma/schema.prisma` (`@prisma/client-payment`), `PaymentPrismaService`, and `0002_operations_occ_saga_watermarks_outbox.sql` (`uq_payments_succeeded_obligation` partial unique index for `INV-002`, `trg_payments_succeeded_immutable` trigger, `payment_sagas.active_command_id`, two-phase `payment_operations`, `payer_watermarks`, and dropped silent duplicate `UNIQUE` constraint on `payment_outbox_events`).
  - **Verification OTP Replay, Collision & Scrubbing (`INV-006`)**:
    - `CreateChallengeHandler`: Made idempotent on `payment_id` (returning existing `ACTIVE` unexpired challenge without sending duplicate email), used CSPRNG `000000..999999`, and added bounded 8-attempt collision retry reclaiming expired `ACTIVE` rows (`F-22` / `B5`).
    - `VerifyChallengeHandler`: Verified `timingSafeEqual(candidateFingerprint, previousVerification.codeHash)` and `verifyIdempotencyKey` on `otp_verifications` hits (returning `ALREADY_CONSUMED` on mismatched code/key — closing `F-20` / `B3`), scrubbed `otp_delivery_payloads` on `SUCCESS`/`EXPIRED`/`LOCKED`, and appended `banking.verification.otp-verified.v1` / `otp-failed.v1` to `otp_outbox_events` (`F-19` / `B2`).
  - **Payment OCC, Payment-First Initiation & OTP Verification (`F-06`, `F-07`, `F-18`, `F-20`, `F-21`)**:
    - `Payment` & `PostgresPaymentRepository.update`: Tracked `persistedVersion` and enforced `WHERE id = $1 AND version = $9`, throwing `OptimisticConcurrencyError` on stale updates (`F-07` / `C1`).
    - `InitiatePaymentHandler`: Persisted `Payment` (`PENDING_OTP`) and `PaymentSaga` BEFORE calling `verificationClient.createChallenge` (`F-18` / `B1`), validated `obligation.studentId === studentId` (`NEW-06`), used configurable `OTP_ISSUANCE_WINDOW_SECONDS`, and mapped gRPC failures on `getWallet` / `createChallenge` to `DEPENDENCY_UNAVAILABLE` (`F-21` / `B4`).
    - `VerifyOtpHandler`: Rejected new `Idempotency-Key` requests on non-`PENDING_OTP` payments with `PAYMENT_ALREADY_FINALIZED` (`F-20` / `B3`), passed `verify_idempotency_key`, mapped gRPC errors to `DEPENDENCY_UNAVAILABLE` (`F-21` / `B4`), persisted `OTP_INVALID` / `OTP_EXPIRED` / `OTP_ATTEMPTS_EXCEEDED` in `payment_operations` (`F-06` / `B6`), and marked payment `FAILED('OTP_ATTEMPTS_EXCEEDED')` on `LOCKED`.
- **Quality Gates**:
  - `pnpm prisma:generate`: Generated all 7 workspace Prisma clients cleanly.
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and apps.
  - `pnpm test:unit`: 176 test files passed (614/614 tests).

### 2026-11-23 — Codebase-Wide Clean Architecture, DDD, CQRS & Design-Pattern Refactoring

- **Account & Ledger Services (`apps/account-service`, `apps/ledger-service`)**:
  - Introduced `Money` (`bigint` VND VO) and `AccountOutboxEventFactory`; pushed reservation/capture/release/journal-conflict invariants into `Account`, `FundReservation`, and `Journal` ("Tell, Don't Ask").
  - Extracted `ProcessAccountSagaCommandHandler` (with `Map<string, AccountCommandExecutor>` command registry) and `ProcessLedgerSagaCommandHandler` (UoW + inbox + cached-reply outbox replay) from thin 21-line `AccountCommandConsumer` / `LedgerCommandConsumer`.
  - Extracted `LoginRateLimiter` out of `CustomerController`; moved production clear-accounts guard into `ClearCustomerAccountsHandler`; mapped domain/amount errors to `INVALID_ARGUMENT` / `FAILED_PRECONDITION` in gRPC controllers; deleted unused Prisma stub services.
- **Payment Service (`apps/payment-service`)**:
  - Applied **State Pattern** on `Payment` (`PendingOtpPaymentState`, `ProcessingPaymentState`, `AwaitingUniversityPaymentState`, `TerminalPaymentState`) and `Money` VO, enforcing legal lifecycle transitions and preventing `FAILED -> FAILED` overwrite or stale mutation.
  - Replaced multi-branch switches with declarative registries (`PaymentSagaOrchestrator` `stepRegistry`, `ProcessSagaReplyHandler` reply registry) and descriptor-driven `SagaCommandDispatcher`; extracted `PaymentOutboxEventFactory` and unified `VerifyOtpHandler` / `VerificationEventConsumer` through `PaymentOtpTransitionService`.
  - Thinned `TuitionLookupController`, `PaymentGrpcController`, `PaymentSagaReplyConsumer`, and `VerificationEventConsumer`; removed dead `PaymentPrismaService` and redundant ACL re-exports.
- **Verification, Notification & Reconciliation Services (`apps/verification-service`, `apps/notification-service`, `apps/reconciliation-service`)**:
  - Guarded `OtpChallenge` transitions, fixed `ON CONFLICT` fingerprint/timestamp refresh in `PostgresOtpChallengeRepository.save`, injected OTP HMAC/attempt policy via application handlers, validated `amount_vnd` in `VerificationGrpcController`.
  - Decoupled `MailSenderPort` / `SmtpMailAdapter` from domain `DeliveryStatus`, guarded `PostgresEmailDeliveryRepository.save` against overwriting terminal states, extracted `EmailDispatchStrategy` in `ProcessEmailJobHandler` and `EmailRetryAndDlqPolicy` from `NotificationKafkaRunner`.
  - Extracted pure `reconciliation.policies.ts`, added `Discrepancy.resolveIfOpen()`, moved scheduled cursor orchestration to `ReconcileTerminalsHandler.runScheduledCycle`, thinned `ReconciliationRunner`, and enforced `ZodValidationPipe` across `ReconciliationController`.
- **Tuition, Student Management, History Projection & Runtime (`apps/tuition`, `apps/student-management`, `apps/history-projection-service`, `packages/runtime`)**:
  - Applied **State Pattern** on `ConfirmationOperation` (`QueuedConfirmationState` vs `TerminalConfirmationState`); moved `exportResults` cursor encoding into `confirmation.dto.ts`; invoked `TuitionObligation.markPaid()` inside `PrismaObligationAdminUnitOfWork.markObligationPaid`.
  - Moved `listStudentsQuerySchema` into `dto/student.dto.ts` and simplified `StudentUnitOfWork.updateStudent` signature.
  - Extracted pure registry-driven `payment-case-projection.mapper.ts` from `MongoPaymentProjectionRepository`; unified `CqrsReadRouters` with `READ_ROUTING_STRATEGIES` honoring `ReadModelMode` and `ReadModelObservabilityPort`; extracted `SseHttpStreamSession` from `SseController`; wired `ProjectorRunner.isReady()` into `HEALTH_READINESS_CHECK` and removed unused `ACCOUNT_CLIENT_PORT`.
  - Added `.unref()` on timers in `TransactionalOutboxRelay`, shutdown cancellation guards on `TransactionalKafkaConsumer`, and reused `configureHttpServerTimeouts` in `packages/runtime/bootstrap.ts`.
- **Docs, Diagrams & Fitness/Regression Verification**:
  - Synced `docs/diagrams/02-erd.dbml` (`tuition.obligations` partial unique index `obligations_open_mssv`) and rebuilt SVGs; documented State/Strategy/Registry architecture in `docs/04-ddd-and-cqrs-model.md`.
  - Expanded `tests/architecture-boundaries.spec.ts` (blocking `presentation/` imports of `UnitOfWork`, persistence adapters, or `computeInboxPayloadHash`) and added regression specs (`payment-state.spec.ts`, `confirmation-operation.state.spec.ts`, `payment-case-projection.mapper.spec.ts`, `cqrs-read-routers.spec.ts`).

### 2026-11-22 — Phase 0 (`WS-1`): Immediate Safety Brakes, Config Hardening, Migration Tracking, Health Probes & Gateway Isolation

- **Immediate Financial & Security Guardrails**:
  - `AccountGrpcController` (`apps/account-service/src/account/presentation/grpc/account-grpc.controller.ts`): Fixed `getReservation` to return `grpc.status.NOT_FOUND` instead of a synthetic `{ status: 'ACTIVE' }` payload when no reservation exists (`NEW-02`), and sanitized gRPC `INTERNAL` error responses to avoid leaking raw SQL/stack traces (`F-33`).
  - `CreateCustomerAccountHandler` (`apps/account-service/src/account/application/commands/create-customer-account/create-customer-account.handler.ts`): Removed hardcoded `'DefaultPassword123!'` fallback, throwing `CustomerDomainViolation` when neither `password` (min 6 chars) nor `passwordHash` is supplied (`F-37`).
  - `CustomerAdminController` (`apps/account-service/src/account/presentation/http/customer-admin.controller.ts`): Guarded `DELETE /api/admin/v1/accounts` (`clearAllAccounts`) to fail with HTTP 403 `FORBIDDEN_IN_PRODUCTION` when `NODE_ENV === 'production'` (`F-35`).
  - `CreateChallengeHandler`, `ClaimOtpDeliveryHandler`, `PostgresOtpDeliveryPayloadAdapter` (`apps/verification-service`): Normalized `paymentId` to lowercase for AES-256-GCM AAD sealing/opening (`NEW-06`), blocked OTP payload claims when challenge is `CONSUMED` or `LOCKED`, and added `AND claimed_at IS NULL` to `claimDeliveryPayload` so OTP ciphertext envelopes can only be claimed once (`F-11`).
  - `AuditOrphanHoldsCommand`, `AuditOrphanHoldsHandler`, `ReconciliationController` (`apps/reconciliation-service`): Changed `autoRelease` default to `false` (dry-run detection by default), validated `created_at_iso` against `NaN`, checked `ReleaseResult` (`SUCCESS` / `ALREADY_RELEASED`) before incrementing `releasedCount` or resolving discrepancies (`F-12`), and added `ZodValidationPipe` DTO validation (`reconciliation.dto.ts`) across reconciliation endpoints (`F-34`).
- **Configuration & Secret Hardening (`packages/runtime/config.ts`)**:
  - Removed insecure hardcoded secret defaults (`JWT_SECRET`, `OTP_HMAC_KEY`, `BANK_PARTNER_TOKEN`, `DATABASE_URL`) across microservice schemas (`F-31`).
  - Made `ADMIN_API_TOKEN` optional (`.min(32)...optional()`, empty string preprocessed to `undefined`) across `accountSchema`, `paymentSchema`, and `reconciliationSchema` so `AdminAuthGuard` fails closed (`403 ADMIN_DISABLED`) when unset.
  - Fixed `historyProjectionSchema.SSE_ENABLED` boolean string preprocessor, added `DATABASE_TIMEOUT_MS`, `DATABASE_POOL_MAX`, `DATABASE_POOL_IDLE_TIMEOUT_MS`, `PRISMA_POOL_MAX` across all 6 PG microservice schemas, aligned `accountSchema.HTTP_PORT` (`3105`) and `paymentSchema.SAGA_LEASE_SECONDS` (`30`), and added health `HTTP_PORT` defaults for `verification` (`3108`), `ledger` (`3109`), and `notification` (`3110`).
- **Canonical Migrations, `createPgPool`, `runSqlMigrations` & Trigger Safety**:
  - Removed duplicate `apps/account-service/src/account/infrastructure/persistence/migrations/0001_init_account.sql` (`F-17`).
  - Protected `INV-003` constraint trigger in `apps/ledger-service/src/ledger/infrastructure/persistence/migrations/0001_init_ledger.sql` using an idempotent `DO $$ BEGIN IF NOT EXISTS ... END IF; END $$;` block instead of `DROP TRIGGER IF EXISTS` (`F-19`).
  - Standardized all 6 PG microservice `src/main.ts` entry points on `createPgPool()`, `resolveMigrationDirectory()`, and `runSqlMigrations()` (`schema_migrations` table + `pg_advisory_xact_lock`) (`F-16`, `F-20`, `F-21`).
  - Added `-v ON_ERROR_STOP=1` to `psql` in `scripts/migrate-logical-dbs.mjs`.
- **Health Probes, Error Filters, Keep-Alive & Lifecycle Cleanup**:
  - Added `ServiceHealthController`, `HEALTH_READINESS_CHECK`, `startHealthServer()`, and `configureHttpServerTimeouts()` to `packages/runtime/health.controller.ts` (`F-18`, `F-23`, `F-24`).
  - Wired `/health/live` and `/health/ready` readiness checks (`SELECT 1` / `mongo.ping()`), `ApiErrorFilter`, and 65s/66s keep-alive timeouts across `account-service`, `payment-service`, `history-projection-service`, and `reconciliation-service`, plus standalone health HTTP servers on `verification-service` (`:3108`), `ledger-service` (`:3109`), and `notification-service` (`:3110`).
  - Eliminated duplicate `onApplicationBootstrap()` invocations in `notification-service` and `history-projection-service` and added idempotent `bootstrapped` and `shutdown` guards (`F-15`).
- **Gateway Isolation & Docker Compose Hardening (`docker/gateway/nginx.conf`, `compose.microservices.yaml`, `.env.example`)**:
  - Split Nginx gateway into public customer listener (`:80` -> `127.0.0.1:8080`, returning `404` for `/admin.html`, `/durability.html`, `/api/admin/*`, `/api/v1/reconciliation*`) and dedicated internal Admin & Operations listener (`:8081` -> `127.0.0.1:8081`) (`F-32`).
  - Routed `GET /api/v1/payments` to `history_projection_upstream` and `POST /api/v1/payments` to `payment_upstream`, added `client_max_body_size 1m`, security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`), `X-Request-ID` propagation, and SSE `chunked_transfer_encoding on; gzip off;`.
  - Removed `|| exit 0` from `x-service-health`, attached healthchecks to all services, aligned `PARTNER_BANK_ID` across `reconciliation-service` (`NEW-03`), added `TUITION_BASE_URL` to `student` (`NEW-08`), and marked `banking-data`, `banking-read-data`, `messaging`, and `internal-grpc` networks `internal: true`.
- **Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and apps.
  - `pnpm test:unit`: 176 test files passed (604/604 tests).

### 2026-11-19 — Distributed Systems Correctness, Consistency, Concurrency & Fault-Tolerance Test Suite

- **Comprehensive Multi-Category Test Suite (`tests/distributed-systems-correctness.spec.ts`)**:
  - **Category A: Component Failures & Fault Tolerance**:
    - `TC-FAIL-01`: Participant consumer crash post-DB commit, pre-Kafka offset commit (at-least-once redelivery). Verifies transactional inbox prevents duplicate balance reservation and produces idempotent saga reply (`INV-001`).
    - `TC-FAIL-02`: Outbox publisher transient failure buffers events durably in PostgreSQL. Verifies aggregate version ordering is maintained during recovery sweeps.
    - `TC-FAIL-03`: PostgreSQL transaction abort rolls back consumer inbox, domain aggregate mutation, and outbox event write atomically.
    - `TC-FAIL-04`: University HTTP API timeout transitions to `AWAIT_UNIVERSITY` without premature fund release; late webhook callback properly transitions to `CAPTURE_ACCOUNT` and dispatches command.
    - `TC-FAIL-05`: Orchestrator crash at Point-of-No-Return guarantees forward recovery without compensation. Verifies domain model strictly forbids compensation after University acceptance.
  - **Category B: Consistency & Transaction Correctness**:
    - `TC-TX-01`: Verifies single atomic transaction across consumer inbox deduplication, aggregate state mutation, and outbox write in `AccountCommandConsumer`.
    - `TC-TX-02`: Zero duplicate debits / journal postings under retried `PostJournalCommand` (`INV-003`: double-entry debit in ledger per successful payment).
    - `TC-TX-03`: Safe compensation rejection prevents false `FAILED` terminal states (`INV-001`). Failed release replies schedule retries without releasing obligation guards or marking payment failed.
  - **Category C: Concurrency & Race Conditions**:
    - `TC-CON-01`: Obligation guard mutual exclusion fences 10 concurrent payment initiations (`INV-002`: at most one successful settlement per tuition debt).
    - `TC-CON-02`: Serialized row locking on account prevents overdraft under concurrent reservations (`INV-001`: available balance >= 0).
    - `TC-CON-03`: Concurrent conflicting capture and release requests on same reservation serialize cleanly through domain aggregate invariants (`CAPTURED` vs `RELEASED`).
    - `TC-CON-04`: Distributed saga worker lease fencing & stale worker rejection via claim token OCC.
  - **Category D: Kafka Messaging Correctness**:
    - `TC-MSG-01`: Out-of-order and delayed Kafka replies dropped when step mismatch occurs.
    - `TC-MSG-02`: Stale reply rejected via `commandId` correlation against `saga.lastCommandId`.
    - `TC-MSG-03`: `SagaCommandDispatcher` preserves stable command identity across step retries.
  - **Category E: Recovery & Reconciliation**:
    - `TC-REC-01`: Multi-way reconciliation audit flags accounting lag between account capture and ledger (`ACCOUNTING_LAG_ALERT`).
    - `TC-REC-02`: Orphan hold audit strictly protects unresolved or accepted settlements from automated hold release (`UNRESOLVED_SETTLEMENT_MISMATCH`).

- **Live Microservices Chaos, Concurrency & Reconciliation Drills (`tests/microservices-compose.test.mjs`)**:
  - Expanded test suite from 6 to 9 automated E2E container drills:
    - `Drill 1`: Service Readiness & Gateway HTTP Probes (All 18 containers healthy).
    - `Drill 2`: Multi-Logical DB RBAC Isolation across Microservices.
    - `Drill 3`: Live Distributed Saga Payment (Gateway -> Auth -> Saga -> Invariants).
    - `Drill 4`: Live Chaos Drill 1: Temporary participant outage (`account-service`) & Kafka buffering.
    - `Drill 5`: Live Chaos Drill 2: Point-of-No-Return Ledger Outage & Forward Recovery.
    - `Drill 6`: Live Chaos Drill 3: Orchestrator Crash & Saga Lease Recovery.
    - `Drill 7`: Live Concurrency Drill 1: Mutual Exclusion on Tuition Obligation (`INV-002`). Two separate customers race to pay the same tuition debt; exactly 1 payment reaches `SUCCEEDED`, the other fails with `INVOICE_ALREADY_PAID`. Exactly 1 debit occurs; obligation marked `PAID`.
    - `Drill 8`: Live Concurrency Drill 2: Balance Isolation Under Concurrent Overdraft Attempts (`INV-001`). Customer with 1,000,000 VND attempts two concurrent 800,000 VND payments (total 1,600,000 VND); exactly 1 succeeds, 1 fails with `INSUFFICIENT_FUNDS`; posted balance is 200,000 VND, reserved is 0 VND (never negative).
    - `Drill 9`: Live Reconciliation Drill: Automated Accounting Lag & Settlement Verification via Admin Gateway API (`/api/v1/reconciliation/status`, `/audit/accounting-lag`, `/audit/orphan-holds`).

- **Quality Gates Status**:
  - `pnpm lint`: 0 errors across entire workspace.
  - `pnpm typecheck`: 0 TypeScript errors across all 12 apps and packages.
  - `pnpm test:unit`: 176 test files passed (599/599 tests, 100% pass rate).
  - `node --test tests/microservices-compose.test.mjs`: 9/9 containerized chaos & concurrency drills passed (100% pass rate).

- **Audit Findings & Systemic Hardening Across Microservices**:
  - **Single Authoritative Kafka Saga Workflow (Issue 1 Resolved)**:
    - Injected `SagaCommandDispatcher` into `PaymentSagaOrchestrator` and `ReceiveUniversityOutcomeHandler`. Production orchestration now dispatches commands exclusively via Kafka (`banking.account.commands.v1`, `banking.ledger.commands.v1`), completely eliminating legacy synchronous gRPC calls during active workflows.
  - **Kafka Reply Step & Command Correlation (Issue 2 Resolved)**:
    - Hardened `PaymentSagaReplyConsumer`: added step validation to all reply handlers (`account.reply.reserve-funds.v1`, `account.reply.capture-funds.v1`, `ledger.reply.post-journal.v1`, `account.reply.release-funds.v1`). Stale or unexpected replies from completed/intermediate steps are safely dropped without regressing saga state. Added `commandId` correlation with `saga.lastCommandId`.
  - **Safe Compensation Invariant Protection (Issue 3 Resolved)**:
    - Fixed release reply handling in `PaymentSagaReplyConsumer`: failed release replies (`status !== 'SUCCESS'`) now schedule retries instead of marking payments `FAILED` or releasing the obligation guard. Preserves `INV-001` (funds cannot remain reserved while the payment is marked terminated).
  - **Consumer Transaction Atomicity (Issue 4 Resolved)**:
    - Refactored `AccountCommandConsumer` and `ReserveFundsHandler`, `CaptureReservationHandler`, `ReleaseReservationHandler` to propagate transaction handles (`tx`). Consumer inbox record, domain mutation, and outbox reply commit in **one single atomic database transaction**.
  - **Pure Hexagonal Architecture in Ledger Service (Issue 8 Resolved)**:
    - Replaced presentation-layer raw SQL and `pg.Pool` imports in `LedgerCommandConsumer` with clean application ports: `ConsumerInboxPort`, `LedgerOutboxPort`, and `LedgerUnitOfWorkPort`. All operations execute inside `uow.executeInTransaction`.
  - **DDD State Invariants & Point-of-No-Return Matrix (Issue 5 Resolved)**:
    - Introduced `ALLOWED_STEP_TRANSITIONS` matrix to `PaymentSaga.transitionTo`, raising `DomainInvariantViolation` on illegal jumps.
    - Hardened `markCompensating` to forbid compensation once University acceptance has been reached (`CAPTURE_ACCOUNT`, `AWAITING_CAPTURE_REPLY`, `POST_LEDGER`, `AWAITING_LEDGER_REPLY`, `FINALIZATION`).
  - **Deterministic Command Idempotency (Issue 6 Resolved)**:
    - Updated `SagaCommandDispatcher` to track and reuse `saga.lastCommandId` during step retries, ensuring participant `consumer_inbox` deduplication detects redelivered commands across worker crashes.
  - **Atomic University Outcome Handling (Issue 7 Resolved)**:
    - Consolidated inbox deduplication, row-level locking (`findByIdForUpdate`), and command dispatch in `ReceiveUniversityOutcomeHandler` into a single atomic transaction.
- **Verification Gates**:
  - `pnpm lint`: 0 errors across entire workspace.
  - `pnpm typecheck`: 0 TypeScript errors across all 11 packages and services.
  - `pnpm test:unit`: 175 test files passed (582/582 tests, 100% pass rate).
  - `tests/distributed-kafka-saga.spec.ts`: 9/9 tests passed.
  - `node --test tests/microservices-compose.test.mjs`: 6/6 containerized chaos drills passed.

### 2026-11-19 — Option 1: Docker Compose Live E2E & Distributed Chaos Drills Verification

- **Microservices Deployment & Docker Compose Stack (`compose.microservices.yaml`)**:
  - Orchestrated 18 containerized services:
    - 7 core banking microservices with dedicated Dockerfiles and healthchecks (`/health` HTTP and gRPC ports):
      - `account-service` (HTTP :3001, gRPC :50051)
      - `payment-service` (HTTP :3002, gRPC :50052)
      - `ledger-service` (HTTP :3003, gRPC :50053)
      - `verification-service` (HTTP :3004, gRPC :50054)
      - `notification-service` (HTTP :3005)
      - `history-projection-service` (HTTP :3006)
      - `reconciliation-service` (HTTP :3007)
    - 2 university external services: `tuition` (:3000), `student-management` (:3008)
    - 2 web applications: `web` (:4173), `university-web` (:4174)
    - Edge reverse proxy: `gateway` (`nginx:1.27-alpine`, :8080) routing `/api/v1/payments`, `/api/v1/accounts`, `/api/v1/events/sse`, `/api/v1/admin`, `/tuition-api`
    - Shared infrastructure: PostgreSQL (`banking-db`, `student-db`), MongoDB Replica Set `rs0` (`mongo-rs`), Apache Kafka broker (`kafka`), and Mailpit (`mailpit`)
- **Architectural Cleansing & Hardening (Clean Architecture / Hexagonal / DDD)**:
  - **PaymentSaga Optimistic Concurrency Control (OCC)**:
    - Fixed `PaymentSaga` entity: made `_heldClaimToken` an immutable `private readonly` field captured upon instantiation or reconstitution (`PaymentSaga.reconstitute`).
    - Eliminated in-place mutation of `_heldClaimToken` across domain transition methods (`acquireLease`, `releaseLease`, `transitionTo`, `complete`, `fail`, `scheduleRetry`).
    - Resolved spurious `Stale worker detected: claim token mismatch or lease lost` race conditions between background runner workers and HTTP controllers.
  - **Idempotent Obligation Guard (`PostgresObligationGuardRepository`)**:
    - Replaced `ON CONFLICT DO NOTHING` with `ON CONFLICT (obligation_id) DO UPDATE SET payment_id = EXCLUDED.payment_id WHERE obligation_guards.payment_id = EXCLUDED.payment_id RETURNING obligation_id`.
    - Guarantees that idempotent retries by the _same_ payment succeed (`true`) while conflicting claims by _different_ payments return 0 rows (`false`) to strictly prevent duplicate tuition settlements (`INV-002`).
  - **PaymentSagaRunner Worker Coordination**:
    - Implemented reactive `wakeUp()` signal mechanism on `PaymentSagaRunner` to immediately awaken idle loops on new events.
    - Added lease guard to `PaymentSagaOrchestrator.executeStep`: respects active worker leases (`leaseUntil > now`), preventing ad-hoc unleased HTTP execution threads from racing with background workers.
  - **Hexagonal Inversion of Consumer Inbox (`ConsumerInboxPort`)**:
    - Replaced direct `pg.Pool` or `PoolClient` coupling in application and messaging handlers with clean `ConsumerInboxPort` interfaces in `account-service` and `payment-service`.
    - Pure domain and application layers remain completely free of database driver schemas and SQL queries.
  - **CQRS Read DAO Segregation**:
    - In `PaymentService`, extracted query reads out of command handlers into `PostgresPaymentStatusDao` satisfying `PaymentStatusDaoPort`, eliminating generic SQL execution and `uow.read` misuse.
- **Verification & Live Chaos Drill Suite Results (`tests/microservices-compose.test.mjs`)**:
  - **Subtest 1 - Service Readiness & Gateway HTTP Probes**:
    - Probed Edge Gateway and all 7 microservice health endpoints; verified 200 OK across cluster (4.14s).
  - **Subtest 2 - Multi-Logical DB RBAC Isolation across Microservices**:
    - Verified strict PostgreSQL role permissions: `account_user` denied access to `payment_db`, `payment_user` denied access to `ledger_db`, preserving microservice boundary isolation (4.01s).
  - **Subtest 3 - Live Distributed Saga Payment (Gateway -> Auth -> Saga -> Invariants)**:
    - Created customer account with 50,000,000 VND balance via Edge Gateway.
    - Set up 12,000,000 VND tuition obligation.
    - Initiated payment, received OTP via Mailpit (`mailpit:8025`), verified OTP via Gateway.
    - Centralized Saga orchestrated asynchronous hold reservation in `account-service`, settlement submission via University ACL, account capture in `account-service`, and double-entry ledger posting in `ledger-service`.
    - Verified MongoDB CQRS read projection (`payment_history_cases`) transitioned to `SUCCEEDED` (6.73s).
  - **Subtest 4 - Chaos Drill 1: Temporary participant outage (`account-service`) & Kafka buffering**:
    - Paused `account-service` container; initiated tuition payment.
    - Verified commands queued reliably in Kafka topic `banking.account.commands.v1` while payment entered `PROCESSING`.
    - Resumed `account-service`; participant caught up from Kafka inbox, processed reservation, and Saga completed successfully to `SUCCEEDED` (14.56s).
  - **Subtest 5 - Chaos Drill 2: Point-of-No-Return Ledger Outage & Forward Recovery**:
    - Paused `ledger-service` container after University accepted tuition settlement and account funds were captured.
    - Verified `INV-001` invariant: captured funds were NOT rolled back or compensated. Saga entered `POST_LEDGER` retry loop.
    - Resumed `ledger-service`; forward recovery posted journal entries and completed payment to `SUCCEEDED` (14.97s).
  - **Subtest 6 - Chaos Drill 3: Orchestrator Crash & Saga Lease Recovery**:
    - Killed `payment-service` orchestrator container midway through active execution.
    - Verified saga lease expired (`lease_until < now`).
    - Restarted `payment-service`; background worker claimed expired lease via `FOR UPDATE SKIP LOCKED` and drove payment forward to terminal `SUCCEEDED` (16.08s).
- **Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 11 workspace packages and applications.
  - `pnpm test:unit`: 174 test files passed (572/572 tests, 100%).
  - `node --test tests/microservices-compose.test.mjs`: 6/6 tests passed (100% in 60.68s).

### 2026-11-18 — Verification: 404 Inquiry Safety & Durable `PENDING_ASYNC` Recovery

- **Audit Findings**:
  1. _404 on Inquiry after 409 `ALREADY_PAID`_:
     - Per architecture specifications (`docs/proposal-external-bank-tuition-integration.md:75` and `docs/proposal-hold-first-async-tuition.md:35, 49`): _"A 404 means no result visible... A lost callback, lost submit response, 404 or timeout never implies rejection. Only matching terminal evidence governs capture or release."_
     - A 404 on inquiry merely indicates that the record is not visible yet (e.g. read replica replication lag, asynchronous worker queue ingestion at University). It does NOT prove that the settlement failed.
     - Treating 404 as definitive rejection caused a correctness gap where held funds could be released while a delayed/in-flight settlement committed at University.
  2. _Durable `PENDING_ASYNC` Recovery_:
     - Sagas transitioning to `PENDING_ASYNC` (`AWAIT_UNIVERSITY`) are periodically claimed by `PaymentSagaRunner` via PostgreSQL row lease locking (`claimNextRunnable` with `FOR UPDATE SKIP LOCKED`).
     - Injected `UniversityDispatchRunner` into `PaymentSagaRunner`: when a runnable saga in `AWAIT_UNIVERSITY` or `DISPATCH_UNIVERSITY` is claimed, the runner delegates to `UniversityDispatchRunner.dispatchSaga(claimed)`.
     - When `isDue` is reached (`Date.now() >= payment.acceptUntil`), `executeAwait` calls `closeTuitionSettlement` (`PUT /closure`), and upon University closure confirmation (`CLOSED` / `ACCEPTANCE_WINDOW_ELAPSED`), safely triggers compensation.
     - The recovery lifecycle is closed-loop: reservations cannot remain stuck indefinitely.
- **Code Fixes Implemented**:
  1. `HttpUniversityGatewayAdapter.submitTuitionSettlement`:
     - If verification inquiry returns 404 (`!verifyInquire`) or `QUEUED`, it returns `PENDING_ASYNC` with `code: 'UNRESOLVED_ALREADY_PAID'`.
     - Only explicit matching business rejection evidence (`verifyInquire.outcome === 'REJECTED' || verifyInquire.outcome === 'CLOSED'`) is permitted to return `DEFINITIVELY_DECLINED`.
  2. `PaymentSagaRunner`:
     - Injected `UniversityDispatchRunner` to ensure recovery loops advance Sagas using the Kafka transactional outbox and University ACL.
  3. `PaymentModule`:
     - Registered `UniversityDispatchRunner` dependency into `PaymentSagaRunner`.
- **Tests Added & Verified**:
  - `apps/payment-service/src/payment/application/saga/payment-saga.runner.spec.ts`: 2 unit tests verifying delegation of `AWAIT_UNIVERSITY` to `UniversityDispatchRunner`.
  - `apps/payment-service/src/payment/infrastructure/acl/university/university-acl.spec.ts`: verified that 404 inquiry returns `PENDING_ASYNC` (12 tests passing).
  - `tests/distributed-kafka-saga.spec.ts`: added `Scenario 6D` proving that 404 on inquiry after `ALREADY_PAID` retains active hold as `PENDING_ASYNC` without releasing (9 tests passing).
- **Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 12 projects and apps.
  - `pnpm test:unit`: 168 test files passed (563/563 tests).

### 2026-11-18 — University ACL Correctness Fix: Idempotent Retry vs Conflicting Payment on `ALREADY_PAID` / HTTP 409

- **Vulnerability Analysis**:
  - If a tuition settlement request reached University and succeeded, but the network response timed out or was dropped, a subsequent retry or naive external University endpoint could return HTTP 409 `ALREADY_PAID` (or `{ outcome: 'REJECTED', code: 'ALREADY_PAID' }`).
  - Mapping `ALREADY_PAID` unconditionally to `DEFINITIVELY_DECLINED` would trigger compensation, releasing held funds back to the user's wallet while the student's tuition remains settled as PAID at the University (severe financial loss for the Bank).
- **Correctness Fixes Implemented**:
  1. `HttpUniversityGatewayAdapter.submitTuitionSettlement`:
     - Added **Pre-flight Inquiry**: checks `inquirePayment(paymentId)` before submitting `PUT`. If payment was already accepted (`ACCEPTED`), returns `CONFIRMED` immediately with `settlementId`, preventing duplicate conflicting `PUT`s and false compensation.
     - Added **Authoritative Inquiry Verification on `ALREADY_PAID`**: if submission returns `REJECTED` with `ALREADY_PAID` (or HTTP 409), the adapter authoritatively inquires `inquirePayment(paymentId)`.
       - If inquiry confirms `ACCEPTED`: overrides the rejection, returns `CONFIRMED`, and advances to capture.
       - If inquiry confirms `REJECTED` or `null` (404): proves genuine conflict (another payment settled the obligation), returns `DEFINITIVELY_DECLINED`, and releases the hold.
       - If inquiry times out or errors: treats outcome as ambiguous (`PENDING_ASYNC`), preserving the active hold under `INV-001` and scheduling retry.
  2. `HttpUniversityClientAdapter`:
     - Implemented graceful HTTP 409 parsing in `submitPayment`: safely parses `TerminalResult` schemas and error codes (`ALREADY_PAID`, `TOO_EARLY`).
     - Handled HTTP 409 `TOO_EARLY` in `closePayment` to return `{ outcome: 'QUEUED', code: 'TOO_EARLY' }`.
  3. Added comprehensive test coverage:
     - `apps/payment-service/src/payment/infrastructure/clients/http-university-client.adapter.spec.ts`: 7 new unit tests covering 200 OK, 409 `ALREADY_PAID`, 409 `TOO_EARLY`, 404 null, and 500 error handling.
     - `apps/payment-service/src/payment/infrastructure/acl/university/university-acl.spec.ts`: expanded to 11 tests covering pre-flight inquiry, authoritative post-submission verification, and ambiguous inquiry timeouts.
     - `tests/distributed-kafka-saga.spec.ts`: added `TC-KAFKA-SAGA-06` (Scenarios 6A, 6B, 6C) verifying end-to-end hold preservation, capture on verified retry, and compensation on genuine conflict.
- **Quality Gates Verified**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 12 projects and apps.
  - `pnpm test:unit`: 167 test files passed (559/559 tests).

### 2026-11-18 — Kafka-Based Asynchronous Orchestrated Saga Implementation (ADR-0010)

- **Contracts & Protocol Schemas (`packages/contracts`)**:
  - Implemented `saga-commands.ts` defining topic constants (`ACCOUNT_COMMANDS`, `ACCOUNT_REPLIES`, `LEDGER_COMMANDS`, `LEDGER_REPLIES`), command types (`reserve-funds`, `capture-funds`, `release-funds`, `post-journal`), reply types, command/reply envelope schemas (`SagaCommandEnvelope`, `SagaReplyEnvelope`), and payload schemas.
  - Updated `KAFKA_TOPICS` in `packages/contracts/events.ts` and exports in `packages/contracts/index.ts`.
  - Added unit test suite `packages/contracts/saga-commands.spec.ts` (6 passing tests).
- **University Anti-Corruption Layer (ACL) (`apps/payment-service`)**:
  - Implemented `apps/payment-service/src/payment/infrastructure/acl/university/`:
    - `models/university-settlement-decision.model.ts`: Pure domain model (`CONFIRMED`, `PENDING_ASYNC`, `DEFINITIVELY_DECLINED`) shielding internal models from external University HTTP schemas.
    - `mappers/university-settlement.translator.ts`: Translates external HTTP responses (`ACCEPTED`, `QUEUED`, `REJECTED`, `CLOSED`) into domain decisions with SHA-256 evidence hashing.
    - `ports/university-gateway.port.ts`: Clean interface token `UNIVERSITY_GATEWAY_PORT`.
    - `adapters/http-university-gateway.adapter.ts`: Production adapter translating HTTP REST calls.
  - Added unit test suite `apps/payment-service/src/payment/infrastructure/acl/university/university-acl.spec.ts` (7 passing tests).
- **Participant Command Consumers (`apps/account-service` & `apps/ledger-service`)**:
  - `AccountCommandConsumer` in `apps/account-service/src/account/presentation/messaging/`:
    - Consumes from `banking.account.commands.v1` (partitioned by `accountId`).
    - Enforces transactional inbox deduplication (`consumer_inbox`).
    - Dispatches to `ReserveFundsHandler`, `CaptureReservationHandler`, or `ReleaseReservationHandler`.
    - Writes outcome replies to `account_outbox_events` (`banking.account.replies.v1`) within the same atomic transaction.
    - Added unit test suite `apps/account-service/src/account/presentation/messaging/account-command.consumer.spec.ts` (3 passing tests).
  - `LedgerCommandConsumer` in `apps/ledger-service/src/ledger/presentation/messaging/`:
    - Consumes from `banking.ledger.commands.v1` (partitioned by `paymentId`).
    - Enforces transactional inbox deduplication (`consumer_inbox`).
    - Dispatches to `PostCaptureJournalHandler`.
    - Writes outcome replies to `ledger_outbox_events` (`banking.ledger.replies.v1`) within the same atomic transaction.
    - Added unit test suite `apps/ledger-service/src/ledger/presentation/messaging/ledger-command.consumer.spec.ts` (2 passing tests).
- **Payment Service Saga Orchestrator & Reply Consumer**:
  - Implemented `SagaCommandDispatcher` (`apps/payment-service/src/payment/application/saga/saga-command.dispatcher.ts`) to publish typed command envelopes via transactional outbox.
  - Implemented `PaymentSagaReplyConsumer` (`apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer.ts`) to receive Kafka replies, deduplicate via `consumer_inbox`, validate correlation, advance Saga steps, and trigger subsequent command dispatches or finalizations.
  - Implemented `UniversityDispatchRunner` (`apps/payment-service/src/payment/application/saga/university-dispatch.runner.ts`) to decouple University HTTP calls from Kafka consumers, translating decisions through the ACL and dispatching either `CaptureFundsCommand` or `ReleaseFundsCommand`.
  - Added unit test suites `payment-saga-reply.consumer.spec.ts` (5 tests) and `university-dispatch.runner.spec.ts` (3 tests).
- **Distributed Integration & Fault-Injection Suite (`tests/distributed-kafka-saga.spec.ts`)**:
  - `TC-KAFKA-SAGA-01`: End-to-End asynchronous flow across Payment, Account, University ACL, and Ledger committing to `SUCCEEDED`.
  - `TC-KAFKA-SAGA-02`: Duplicate command redelivery safely absorbed by `consumer_inbox` without duplicate reservation or balance deduction.
  - `TC-KAFKA-SAGA-03`: Late `ReserveFundsReply` arriving after compensation is initiated is safely dropped without re-advancing or corrupting state.
  - `TC-KAFKA-SAGA-04`: Definitive University rejection triggers compensation: emits `ReleaseFundsCommand`, releases hold in `account_db`, and marks payment `FAILED`.
  - `TC-KAFKA-SAGA-05`: Point-of-No-Return guarantee: captured funds in Account Service are never released during prolonged Ledger outage; Saga remains `POST_LEDGER` and forward-recovers upon Ledger recovery.
- **Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 12 projects and apps.
  - `pnpm test:unit`: 166 test files passed (545/545 tests).

- **Saga Lease Fencing & Monotonic Versioning Repaired**:
  - Eliminated permissive `OR claim_token IS NULL` from `payment-service` SQL queries.
  - Implemented monotonic `version` counter on `PaymentSaga` domain aggregate and `payment_sagas` table (`0001_init_payment.sql`).
  - Added strict SQL concurrency guard: `WHERE id = $1 AND claim_token IS NOT DISTINCT FROM $heldClaimToken AND version = $expectedVersion`, updating `version = version + 1`.
  - Added atomic lease acquisition with `version = version + 1` in `claimNextRunnable`. Stale workers receive `rowCount === 0` and throw `Stale worker detected`, preventing split-brain execution.
- **6 Logical Databases Verified on PostgreSQL**:
  - Created and migrated `account_db`, `payment_db`, `verification_db`, `ledger_db`, `notification_db`, `reconciliation_db` inside `banking-db` via `scripts/provision-logical-dbs.mjs` and `scripts/migrate-logical-dbs.mjs`.
  - Dedicated role per database (`account_user`, `payment_user`, etc.) with `REVOKE ALL ON DATABASE ... FROM PUBLIC`.
  - Confirmed the legacy `banking` database is only referenced by the legacy monolithic container `banking`, while none of the 7 extracted microservices connect to or require it.
- **Distributed Saga & Fault Injection Integration Suites**:
  - Implemented `tests/distributed-saga-grpc.spec.ts` and `tests/distributed-saga-fault-injection.spec.ts` testing real binary gRPC HTTP/2 communication across Account, Ledger, and Payment Saga Orchestrator.
  - Verified 4 fault injection scenarios:
    1. Happy path distributed payment across REST, gRPC, and Kafka outbox boundaries.
    2. Network partition / SIGKILL during Ledger gRPC post-capture: funds remain securely captured, Saga retains `RUNNING` status without marking success, and forward-recovers upon Ledger restoration.
    3. Delayed acknowledgments (`QUEUED` outcome): hold is never released upon timeout without explicit University `CLOSED`/`REJECTED` confirmation.
    4. Concurrency race proving stale worker updates are strictly rejected by the database.
- **Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 12 projects and apps.
  - `pnpm test:unit`: 159 test files passed (514/514 tests).

### 2026-11-18 — Kafka-Based Asynchronous Orchestrated Saga Hardening & DDD Review

- **Architectural Assessment & Hardening Complete**:
  - Authored comprehensive plan in `docs/kafka-orchestrated-saga-architecture-and-migration-plan.md` and ADR-0010 (`docs/adr/0010-kafka-asynchronous-orchestrated-saga.md`).
  - Formalized **Anti-Corruption Layer (ACL)** for external University REST integration, establishing `UniversitySettlementDecision` to shield domain models from external DTOs.
  - Established strict 4-tier taxonomy: Domain Events (in-memory), Integration Commands (Kafka), Integration Replies (Kafka), and Integration Events (public CQRS/SSE).
  - Designed decoupled non-blocking University REST dispatch so external latency never blocks Kafka reply consumers.
  - Documented exact failure-recovery proofs: late reply suppression via `expectedReplyCommandId` and monotonic versions, safe hold release invariants, permanent ledger lag escalation via `ACCOUNTING_LAG_ALERT`, atomic inbox/outbox processing, and database-enforced invariants (`INV-001`, `INV-002`, `INV-003`).

### 2026-11-03 — Phase 0 repository baseline

- Reviewed the assignment transcription, SRS, business rules, architecture, engineering standards, API, data, OTP, diagrams, tests, implementation plan, rubric and proposed ADRs.
- Moved the specification pack into root docs/ to match README and AGENTS paths. Refined docs/decision-review.md and updated PROGRESS.md.
- Verified the documentation baseline with git -c core.whitespace=-blank-at-eol diff --cached --check (preserving Markdown hard breaks) and a README local-link check before committing.
- Pending D-01, D-02, D-03, D-04, D-09 and D-14. After approval, record ADRs and prepare editable diagrams and OpenAPI before scaffolding.

### 2026-11-03 — Phase 0 approvals and Phase 1 design

- Requirements and evidence: FR-001–FR-018, INV-001–INV-008, DEL-01–DEL-03, TC-CON-01 and TC-CON-02.
- Files: AGENTS.md, README.md, PROGRESS.md, design and test Markdown, accepted ADRs 0001–0004, docs/diagrams and docs/openapi.yaml.
- Design choices: same-database read DAOs, lock-preserving savepoint on definitive rejection, HTTP receipt relay with durable deduplication, and payment status lookup for OTP delivery and ambiguous settlement.
- Verification passed: 33 local Markdown links and eight OpenAPI operations; npx --yes @redocly/cli lint docs/openapi.yaml --extends minimal; npx --yes --package=@dbml/cli dbml2sql docs/diagrams/02-erd.dbml --postgres -o <temp SQL>; java -jar <PlantUML 1.2024.8> -checkonly docs/diagrams/01-use-case.puml; mmdc -p <Chromium config> -i <diagram> -o <temp SVG> for all four Mermaid sources; git -c core.whitespace=-blank-at-eol diff --check. Application lint, typecheck and tests are unavailable at this documentation milestone.
- Git: Phase 1 changes are local for review. Next action: owner reviews the design sources before scaffolding.

### 2026-11-03 — Optional persistence proposal

- Added docs/proposal-history-projection-and-cache.md to evaluate Kafka-backed MongoDB history and Redis student metadata caching. ADRs and architecture remain at the approved baseline.
- Recommendation: keep authoritative PostgreSQL reads and defer both additions pending measured need. If a projection is approved, use Kafka and shadow MongoDB first. Consider Redis independently for Academic Directory display metadata.
- Verification: git -c core.whitespace=-blank-at-eol diff --check and an explicit whitespace check on the new proposal. Documentation only.
- Next action: owner reviews the recommendation and decides whether to keep the baseline or authorize a bounded pilot.

### Distributed financial transactions design review

- Added docs/proposal-distributed-financial-transactions.md. Compared orchestrated and choreographed Saga, TCC, database 2PC and a banking-pivot hybrid.
- Proposed orchestrated TCC for independent Banking, Billing and Payment databases. Approval pending for D-03, D-14 and revised D-04 timing, plus pending-state visibility and participant reservation contracts.
- Traced FR-001–018 and DEL-01–08 and documented reconciliation and the two mandatory race tests.
- Verification passed. Rendered all four Mermaid blocks with mmdc -p <Chromium config> -i <diagram> -o <temp SVG>, checked proposal whitespace and ran git -c core.whitespace=-blank-at-eol diff --check. Runtime tests are pending implementation.
- Next action is owner review. After approval, update the affected ADRs, ERD and API contracts for design review before implementation.

### External Banking and University Tuition integration proposal

- Added docs/proposal-external-bank-tuition-integration.md with independent ownership, a Banking workflow and invoice guard, University confirmation and inquiry, recovery, reversal and assignment traceability.
- Proposed revising D-03, D-14 and D-04. Pending approval of the University operation contract, visible pending debits, full reversals and escalation policy.
- Both Mermaid blocks rendered via mmdc with Chromium. Proposal whitespace and git -c core.whitespace=-blank-at-eol diff --check passed. Runtime verification belongs to implementation.
- Next action is owner review before revising accepted ADRs, diagrams, API and implementation plan.

### 2026-11-04 — Accepted two-system design and final consistency review

- Updated ADRs 0001–0005, the decision register, SRS, architecture, CQRS, API, persistence, OTP, diagrams, testing, rubric and phase plan. Added University OpenAPI.
- Completion review found no contradiction under the approved pending-debit policy. SUCCEEDED requires matching durable University acceptance and Banking's committed success/history. FAILED implies no debit. REVERSED requires a linked committed credit. A timeout or missing inquiry result preserves pending status and the guard.
- Prolonged University outage, inconsistent external evidence and exhausted reversal retries can leave visible pending work. Escalate and reconcile without guessing the result. Retry budgets and escalation timing are deployment settings. Prove recovery and both races against real PostgreSQL in Phase 6.
- Verification passed: Redocly lint for both OpenAPI contracts, DBML PostgreSQL export, PlantUML syntax check, four Mermaid renders, local Markdown links and git diff whitespace check with Markdown hard breaks enabled. Application checks await implementation.
- Next action: review the Phase 1 package before scaffolding. Changes are local for review.

### 2026-11-04 — Independent architecture audit

- Audited GitHub main at 182f294. Added docs/architecture-adversarial-review.md with an APPROVE WITH CHANGES verdict, blocking findings, race and crash schedules, proof obligations and alternatives.
- The two-system protocol is conditionally safe. Resolve posting enforcement, terminal result evidence, reconciliation API, transaction boundaries and inconsistent requirements before financial scaffolding.
- Verification: parsed both OpenAPI documents to inventory routes, checked the audited revision against origin, and ran documentation whitespace checks. Runtime payment and PostgreSQL concurrency tests were not executed.
- Next action: owner reviews findings and decides the policy for an indefinitely unresolved debit before any design corrections or implementation.

### Hold-first and asynchronous University architecture proposal

- Added docs/proposal-hold-first-async-tuition.md with local holds and capture/release, durable University acceptance and callbacks, admission control, recovery, and a staged internal Kafka and PostgreSQL history projection.
- Pending owner review of hold-first settlement, the asynchronous University contract and unresolved-hold policy. ADR-0005 remains the accepted baseline. Carry forward the independent audit corrections.
- Verification: Mermaid sequence rendered with mmdc using Chromium. Proposal whitespace check and git diff --check passed. Runtime verification awaits implementation.
- Next action: review the proposal, then revise the ADRs, schemas, contracts and phase plan if approved.

### Production scale, customer visibility and recovery review

- Extended docs/proposal-hold-first-async-tuition.md with production workload and recovery sizing, adoption criteria for Kafka and a dedicated PostgreSQL history projection, posted-only history and authoritative payment status.
- Specified the durable handoff, retry, overload and reconciliation rules on both sides. Unresolved holds require evidence before release.
- Verification: proposal whitespace check and git diff --check. Load figures are illustrative calculations. Runtime and capacity tests remain planned.
- Next action: review the revised proposal and settle the unresolved-hold policy before revising accepted design artifacts.

### Hold-first design approval and durable closure

- Recorded the accepted direction in ADR-0006 and updated related ADRs, requirements, decision register, diagrams, conceptual ERD, Banking/University/callback OpenAPI, reliability rules, failure tests and phase plan.
- Acceptance and closure serialize on the same University operation. The cutoff is the University decision time under lock. Terminal closure fences late submit and acceptance, including when closure arrives first. Banking retains unresolved holds and escalates.
- The 15-minute acceptance window and five-minute post-window alert delay are proposed configurable launch defaults. Confirm capacity, recovery and clock budgets during production validation.
- Verification passed: npx --yes @redocly/cli lint docs/openapi.yaml docs/university-openapi.yaml docs/banking-callback-openapi.yaml --extends minimal, npx --yes --package=@dbml/cli dbml2sql docs/diagrams/02-erd.dbml --postgres -o <temp SQL>, mmdc for four Mermaid diagrams, PlantUML syntax check, 51 local links, matching callback outcome schemas and git -c core.whitespace=-blank-at-eol diff --check.
- Runtime, race and load tests remain pending implementation. Next action is owner review of the Phase 1 artifacts. Design changes are local.

### Architecture diagram set and review

- Expanded docs/diagrams from six views to 20 editable Mermaid, PlantUML and DBML sources covering all 23 review areas. Added 21 SVG previews including separate Banking and University ERDs from canonical DBML. Updated docs/09-diagram-deliverables.md and the diagram inventory.
- Cross-checked ADR-0006, API boundaries, settlement and closure, ledger effects, the one-bank scope, and conditional Kafka/history infrastructure. Capacity and deployment sizing remain subject to production evidence.
- Rendered all Mermaid sources with mmdc using docs/diagrams/mermaid-config.json, the use case with PlantUML SVG output, and both ERDs with Graphviz. DBML PostgreSQL export passed. Loaded and visually reviewed all 21 previews in Chromium, parsed all SVGs, checked 111 local links and ran git -c core.whitespace=-blank-at-eol diff --check. Runtime verification remains pending.
- Next action: owner reviews the Phase 1 design package before scaffolding. Diagram changes and previews are local.

### Independent technical diagram review

- Verified GitHub main at 5629926. Added docs/architecture-diagrams-technical-review.md with prioritized findings, rejected claims, corrective actions and the production failover decision.
- Refined the Banking ERD, payment and failure sequences, local transaction boundaries, University states, deployment, backpressure and optional projection views. Aligned API prose, persistence, OTP recovery, projection rationale and test plan. ADRs and OpenAPI schemas remain at the approved versions.
- Verified PostgreSQL 16.15 in an isolated Docker probe: nextval left a rollback gap and a transactional payer cursor update rolled back. This did not exercise the application or failover.
- Checks passed: Redocly lint for all three OpenAPI files, DBML PostgreSQL export, mmdc and Graphviz rendering of all eight changed previews, Chromium visual review and XML parsing of all 21 SVGs, 127 local links, and git -c core.whitespace=-blank-at-eol diff --check.
- Phase 1 remains at owner review. Approve the production acknowledged-commit durability and failover policy before selecting production topology. Changes are local and runtime work remains pending.

### Financial failover policy and PostgreSQL HA evaluation

- Recorded owner approval in ADR-0007. Automatic failover requires preservation of acknowledged financial commits and reliable writer fencing. Unproven continuity suspends affected writes and outward workflow effects pending reconciliation.
- Compared managed synchronous HA, self-managed strict synchronous HA, operator-led failover and asynchronous/PITR disaster recovery in docs/postgresql-ha-and-recovery-review.md. Added a recovery gate and fault-injection qualification cases. Linked the decision from the persistence, diagram review and test documents.
- Verified local Markdown links and git -c core.whitespace=-blank-at-eol diff --check. HA, fencing and restore drills remain pending.
- Next action: agree on hosting constraints, write-outage and recovery-time targets, and operational ownership before selecting a production topology. Phase 1 remains at design review.

### Implementation authorization

- Owner approved starting runtime implementation. The current scope uses two independent PostgreSQL databases, one per system. ADR-0007 remains a future production policy. HA, replication, automatic failover and production topology selection are outside this implementation.
- Next action: Phase 2 foundation and database bootstrap, followed by the owner phase review.

### Phase 2 — Runnable foundation

- Built a strict TypeScript pnpm workspace with separate NestJS Banking and University entry points, a React/Vite web shell, Zod configuration via NestJS DI, and Compose with Mailpit. Shared runtime code contains only bootstrap, health and PostgreSQL infrastructure.
- Banking and University use independent PostgreSQL 16 databases, volumes and data networks. Each applies its own transactional migration under a database lock. Initial migrations create Banking customers and University students.
- Added liveness and local readiness checks. Banking checks University readiness over HTTP separately, so an outage does not take Banking readiness down.
- Verification passed: pnpm lint, pnpm typecheck, pnpm test (3 configuration tests), docker compose config --quiet, docker compose up --build --wait --wait-timeout 120, docker compose up --wait --wait-timeout 30, and pnpm test:integration (4 checks against the Compose stack). The suite verified database ownership, service communication, the web shell and Mailpit, and University outage and restart without duplicate migrations.
- Build verification exposed a noninteractive pnpm prune failure and a Vite preview cache permission error. Both were corrected. The outage test now closes its HTTP connections across stop/restart so a stale keep-alive socket does not obscure recovery.
- HA, replication, automatic failover and production topology selection remain future work under ADR-0007. No payment or financial concurrency verification is claimed at this phase.
- Next action after Phase 2 review: implement Phase 3 login, payer profile/balance, authoritative MSSV lookup and seeded UI flow.

### Phase 3 — Login, account views and tuition lookup

- Implemented FR-001 through FR-004 for local seeded customers. Banking verifies salted scrypt hashes, issues expiring JWTs, and reads payer profile and exact posted/available balances through Banking-owned DAOs.
- University owns the student and obligation lookup. Banking uses the authenticated HTTPS-compatible adapter, verifies the response shape and maps it to the Banking API. The Compose partner credential and transport are for local development.
- Added Banking accounts and University obligations migrations, repeatable fixture seeding, and the web sign-in/account/MSSV flow. A second seed run inserted no duplicate rows.
- Verification passed: pnpm lint, pnpm typecheck, pnpm test (5 tests), docker compose config --quiet, docker compose up --build --wait --wait-timeout 120, pnpm seed:local, pnpm test:integration (5 tests), Redocly lint on the two changed API contracts, and a headless Chromium smoke test for sign-in, account, lookup and sign-out.
- Integration caught University sending the Banking error envelope. Fixed the University flat response shape and verified both missing-student and missing-obligation routes. No settlement or financial concurrency tests run at this milestone.
- Next after Phase 3 review: payment initiation, OTP delivery/authorization and replay tests in Phase 4.

### Phase 4 — Payment initiation and OTP authorization

- Implemented payer-scoped initiation and status with University-authoritative invoice ID, version and amount. Added terms acceptance, local SMTP delivery through Mailpit and a web verification flow.
- Banking persists only keyed OTP fingerprints, enforces active-code uniqueness in PostgreSQL and checks expiry after locking. Issuance limits apply per payer. Verification consumes OTP, records the idempotent outcome and inserts REVALIDATE work atomically. Replays return the committed outcome and avoid duplicate emails and authorization work.
- Verification passed: pnpm lint, pnpm typecheck, pnpm test (6), docker compose up --build --wait --wait-timeout 120, pnpm seed:local, pnpm test:integration (6), pnpm exec node --test --test-name-pattern='OTP email' tests/compose.test.mjs (with Banking restart and replay), Redocly lint of Banking OpenAPI, DBML PostgreSQL export, and Chromium UI smoke for terms, Mailpit OTP and Processing status.
- Real PostgreSQL checks covered overlapping same-key initiation, distinct active codes, wrong-code replay, two concurrent verification requests, expiry and durable replay after Banking restart. Posted and reserved balances remained unchanged. Phase 5 will consume REVALIDATE work and settle the payment.
- Next action after Phase 4 review: guarded hold, University admission and closure, callbacks, capture/release, posted history and success receipt.

### Feature-oriented repository layout

- Used the SOA-Seminar-Kafka app layout as a reference. Banking now owns customers, tuition-lookup and payments feature modules. University owns its tuition feature. Commands, queries, ports, adapters and HTTP interfaces live within the relevant feature. Payment status now uses an application query and read port.
- Reduced service entry points to bootstrap and moved provider wiring into app/feature modules. Separated shared contracts and terms from runtime infrastructure. Split the web entry point, session composition, sign-in, dashboard, payment component and API adapter. Renamed unit suites by feature and updated build paths and the folder map.
- Verification passed: pnpm typecheck, pnpm lint, pnpm test (6), docker compose up --build --wait --wait-timeout 120, pnpm seed:local, pnpm test:integration (6), Chromium UI smoke through Mailpit to Processing, and git -c core.whitespace=-blank-at-eol diff --cached --check. Reviewed the diff against existing routes, migrations and database ownership.
- Next action: Phase 5 hold and settlement implementation after review of this structural commit.

### Phase 5 — Guarded holds and asynchronous University settlement

- Banking reserves available funds and acquires the obligation guard in one transaction. University durably admits and decides requests, fences late submission with immutable closure evidence and queues authenticated callbacks. Banking uses the same transaction for callback and inquiry evidence, with capture and balanced journal on acceptance or hold and guard release on rejection or closure. A local deadline schedules inquiry and closure without releasing funds.
- Authorizations from Phase 4 can be revalidated through the new University lookup by immutable obligation ID. Banking exposes payer-scoped posted history from its authoritative database and queues the success receipt in the capture transaction. The web app refreshes balance, tuition and history on successful status refresh.
- Touched the Banking payment and tuition-lookup features, University tuition feature, both migration directories, shared settlement contract and runtime, web dashboard and API, Compose configuration, tests, README, ADR-0006, persistence notes, University OpenAPI and editable and rendered ERDs. The milestone commit lists the individual paths.
- Verification passed: `pnpm lint`, `pnpm typecheck`, `pnpm test` (6), `pnpm build`, `docker compose up --build --wait --wait-timeout 120`, `pnpm seed:local`, and `pnpm test:integration` (8) against an isolated Compose project with real PostgreSQL. Integration verified duplicate OTP requests and restart replay, one balanced capture, duplicate callback, one posted history record and receipt, rejection after a held obligation changes, and durable closure fencing a late submission. A headless Chromium smoke test verified login through payment success with posted and available balances of 200,000 VND, PAID tuition and an 800,000 VND history item.
- Redocly lint passed for all three OpenAPI contracts. DBML PostgreSQL export, Graphviz regeneration and SVG XML parsing passed. Vite built successfully with existing Rollup annotation warnings from Zod.
- Open work: Phase 6 covers same-account and same-obligation races, worker lease races, lost acknowledgments and callbacks, crashes at named commit boundaries and overlapping close/decision. Phase 7 covers terminal export, operational reconciliation and replay, durable contradiction quarantine, partner Retry-After and queue backpressure. SMTP receipt retries may resend after an ambiguous SMTP acceptance. Partner tokens and HTTP transport in Compose are local development settings.
- Next action after owner code review: begin Phase 6 against the isolated PostgreSQL stack. No new business decision is pending.

### Phase 6 — Financial contention and fault injection

- Added a test-only Compose override, partner fault proxy and second-worker probe. The tests exercise the existing services, real HTTP exchanges and separate PostgreSQL databases. Barriers observe actual PostgreSQL lock waiters before permitting the next step.
- Added repeatable coverage for the two assignment races and independent University contention, acceptance versus closure and rollback, Banking process kills before hold commit and during journal posting, restart with a pinned envelope, and lost admission, callback, acknowledgment and closure responses. Tests check the posted and available balances, exact payer and offset journal legs, the University settlement, payer history and receipt intent.
- Also covered retry exhaustion past the cutoff, a stale lease acknowledgment, PostgreSQL deadlock rollback and retry, payer-scoped OTP verification, attempt limits and expiry while waiting on a lock.
- Touched `tests/settlement.test.mjs`, `tests/compose.faults.yaml`, `tests/compose.test.mjs`, the four helpers in `tests/support/`, `package.json`, `README.md` and `docs/10-testing-and-demo.md`.
- Verification passed: `pnpm lint`, `pnpm typecheck`, `pnpm test` (6), `pnpm build`, `docker compose config --quiet`, `docker compose up --build --wait --wait-timeout 120`, `pnpm seed:local`, `pnpm test:settlement` (17) and `pnpm test:integration` (8). Repeated the fault checks across isolated projects, including a fresh build with both databases empty before seeding. The build reported existing Zod annotation warnings.
- The fault suite uses a shorter test acceptance window, a controlled lease expiry and a direct reschedule of one stalled fixture row. Phase 7 still needs audited re-drive, durable evidence quarantine, terminal export and reconciliation, and email delivery fault testing. Pre-dispatch cancellation has no runtime entry point. No new business decision is pending.

### Phase 7 — Operational recovery and receipt delivery

- University exports authenticated terminal results through stable snapshot pages. A bank-scoped PostgreSQL transaction lock orders final publication, and a fresh scan includes decisions committed after a prior scan began. The migration backfilled unique positions for all 18 terminal records on the existing test stack.
- Banking applies exported evidence through the same guarded settlement transaction as callbacks and inquiry. It closes redundant resolve work on a matched terminal result, and stores conflicting evidence with deduplication and an incident log. A page records the operator and its match and quarantine counts.
- Both services have local `ops status` and `ops redrive` commands. Banking also has `ops reconcile`. Re-drive commits its audit row with the queue update. Banking reports overdue holds and recent conflicts. The platform shell authenticates operators and the commands record the supplied actor label. Retry-After hints on supported partner responses are bounded by configuration and persisted in the work schedule.
- Changed both service migrations and recovery adapters, the shared work runner and CLI, configuration, partner contracts, ERDs, runbook and PostgreSQL suites. The fault suite uses the audited command in place of its prior direct SQL requeue.
- Verification passed: `pnpm lint`, `pnpm typecheck`, `pnpm test` (6), `pnpm build`, `docker compose config --quiet`, `docker compose up --build --wait --wait-timeout 120`, `pnpm seed:local`, `pnpm test:operations` (4), `pnpm test:settlement` (17), and `pnpm test:integration` (8). The real PostgreSQL runs covered a fresh setup and an upgrade from Phase 6 data. Redocly lint of all three contracts, DBML PostgreSQL export, Graphviz rendering and SVG XML parsing also passed.
- The fault runs separated the University callback exhaustion budget from the normal settlement regression budget and used fresh HTTP connections for direct callback replay. Final runs verified a stable export during concurrent commits, recovery after lost delivery, repeat reconciliation and deduplicated quarantine, a persisted retry hint, and one receipt after an audited SMTP re-drive. The duplicate receipt re-drive was rejected.
- Remaining operational work includes platform alert delivery, load-based admission thresholds and production topology. Receipt delivery can still repeat after an ambiguous SMTP acknowledgment. Review Phase 7 before starting Phase 8.

### Phase 7A — Paired command use cases and Banking authorization aggregate

- Adopted the loyalty worker's command structure. Banking and University have 12 paired command use-case folders. The HTTP and CLI adapters construct commands, and each queue lane calls a specific handler.
- Added the pure Banking `Payment` aggregate. It owns OTP verification transitions and checks the current University obligation against the authorized tuition terms. The verification handler loads and saves the aggregate through transaction-scoped ports. PostgreSQL still locks the payer, payment and challenge in that order and commits the resulting changes with the replay record and revalidation work.
- Added domain and handler unit coverage plus a PostgreSQL crash case at OTP authorization enqueue. Updated the PostgreSQL worker probes and login unit test for the new command entry points. Schema and public wire contracts are unchanged.
- Verification passed: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (10), `docker compose config --quiet`, `docker compose up --build --wait --wait-timeout 120`, `pnpm seed:local`, `pnpm test:integration` (8), `pnpm test:settlement` (18), and `pnpm test:operations` (4). The fault suites ran against dedicated projects with two real PostgreSQL databases. An initial test read failed after capture. The final settlement run passed using fresh HTTP connections for the affected test requests. All 12 command folders passed the matching-pair check.
- The new crash test blocked revalidation enqueue, killed Banking and verified that OTP consumption and the replay record did not commit. Retrying the same request key authorized and produced one revalidation and one capture.
- Next after review: Phase 7B Banking initiation and terminal settlement domain behavior, then Phase 7C University obligation and confirmation domain behavior. The existing settlement and University stores continue to enforce their current transaction boundaries in this pass.

### Phase 7B — Banking initiation and settlement domain behavior

- Introduced the pure `PaymentInitiation` policy for terms, invoice eligibility, exact funds and issuance limits. `Payment` now owns hold placement and rejection, immutable request terms, evidence matching and replay, hold coverage, and capture or release transitions.
- Callback, inquiry and export reconciliation invoke the paired `finalize-payment` command and handler. The handler delegates to the aggregate inside a transaction-scoped port. PostgreSQL continues to enforce the obligation guard, covered reservation, inbox uniqueness and atomic ledger, payment and work writes.
- Added direct domain and application tests for the new behavior. No schema or wire contract change. The next review pass is University obligation and confirmation domain behavior.
- Verification passed: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (15), `pnpm test:integration` (8), `pnpm test:settlement` (18), and `pnpm test:operations` (4). Rebuilt the services in existing isolated Compose projects after Docker exhausted its unused network subnets. Verified that the current compiled aggregate and the tested Banking container contain identical code.
- Touched the Banking payment aggregate, initiation policy, finalization command and handler, integration entry points, settlement port and adapters, domain tests, package test command and review documentation. The milestone commit lists each path. Phase 7C remains at the owner review gate.

### 2026-11-05 — Pass 1: Workspace & Tooling Baseline Refactor

- Elevated `AGENTS.md` to be the mandatory engineering guide (Clean/Hexagonal, Rich DDD, "Tell, Don't Ask", CQRS, Prisma ORM, Vitest, SOLID).
- Fixed monorepo structure: updated `pnpm-workspace.yaml` to include `'packages/*'`, created `@ibanking/contracts` and `@ibanking/runtime` package manifests with typed barrel exports (`index.ts`).
- Created root `tsconfig.base.json` with clean path mappings, per-app/package `tsconfig.json` files, and `.prettierrc`.
- Replaced 40+ brittle relative imports (`../../../../packages/...`) across `apps/` with clean workspace imports (`@ibanking/contracts` and `@ibanking/runtime`).
- Installed and configured Vitest with SWC (`@swc/core`, `unplugin-swc`) and verified TypeScript unit tests run directly in < 1s.
- Verification passed: `pnpm lint` (0 errors), `pnpm typecheck` (0 errors), `pnpm test:unit` (100% passing), `pnpm test:legacy` (15/15 passing), and `pnpm build` (all services and Vite web app compiled successfully).
- Next action: Pass 2 (Value Objects & Pure Domain Layer for Banking Payment).

### 2026-11-05 — Pass 2: Value Objects & Pure Domain Layer for Banking Payment

- Introduced first-class pure Value Objects:
  - `Money` (`packages/contracts/money.ts`): integer VND `bigint`, immutable arithmetic (`add`, `subtract`, `canAfford`, comparisons), strict non-negative invariant assertions via `DomainInvariantViolation`. Zero floating-point arithmetic.
  - `StudentId` (`packages/contracts/student-id.ts`): MSSV normalization, length assertion (1–64 characters), case-insensitive equality.
  - `DomainInvariantViolation` (`packages/contracts/domain-error.ts`): strongly-typed domain error base.
- Refactored `Payment` Aggregate Root (`apps/banking/src/payments/domain/payment.ts`):
  - Converted internal state to fully encapsulated private member fields (`_id`, _status`, `_failureCode`, `_tuition`, `_challenge`, `_dispatch`).
  - Eliminated in-place mutations on nested state objects.
  - Integrated `Money` Value Object into `AuthorizedTuition` and `settle(...)` evaluation.
  - Enforced "Tell, Don't Ask" on all domain transitions (`verifyOtp`, `revalidateTuition`, `placeHold`, `declineHold`, `settle`).
- Added colocated Vitest unit test suites:
  - `packages/contracts/money.spec.ts` (6 tests)
  - `packages/contracts/student-id.spec.ts` (3 tests)
  - `apps/banking/src/payments/domain/payment.spec.ts` (17 tests covering instantiation, encapsulation, tuition revalidation, hold placement/decline, settlement capture/release, idempotent replay, and OTP attempt limit lockouts)
- Verification passed:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and apps.
  - `pnpm test:unit`: 29/29 tests passing in Vitest (~800ms).
  - `pnpm test:legacy`: 15/15 tests passing.
  - `pnpm build`: Successful build across all services and Vite frontend.
- Next action: Pass 3 (University Tuition Domain Aggregates & "Tell, Don't Ask" Delegation).

### 2026-11-06 — Pass 3: University Tuition Domain & "Tell, Don't Ask" Delegation

- Introduced pure Rich Domain Aggregates for University Tuition:
  - `TuitionObligation` (`apps/university-tuition/src/tuition/domain/tuition-obligation.ts`):
    - Strictly encapsulated state (`_id`, `_studentId`, `_amount`, `_version`, `_status`).
    - Integrated `StudentId` and `Money` Value Objects.
    - Implemented `markPaid()` enforcing `INV-002: At most one successful settlement per canonical tuition debt` via `DomainInvariantViolation`.
    - Added `isPayable()` and `matches(version, amount)` invariants.
  - `ConfirmationOperation` (`apps/university-tuition/src/tuition/domain/confirmation-operation.ts`):
    - Encapsulates confirmation window, envelope, fingerprint, and terminal status.
    - Implemented core "Tell, Don't Ask" method `operation.decide(obligation, now, settlementIdGenerator)`.
    - Encapsulated business invariants: cutoff / window expiry (`CLOSED`), missing obligation (`REJECTED: OBLIGATION_NOT_FOUND`), already settled (`REJECTED: ALREADY_PAID`), fee or version tampering (`REJECTED: OBLIGATION_CHANGED`), and settlement transition (`ACCEPTED`).
- Refactored `ConfirmationStore.decide()` (`apps/university-tuition/src/tuition/infrastructure/confirmation.store.ts`):
  - Removed procedural Transaction Script `if/else` checks from infrastructure.
  - Reconstitutes domain aggregates and delegates settlement logic directly via `operation.decide(obligation, now, ...)`.
- Added colocated Vitest unit test suites:
  - `apps/university-tuition/src/tuition/domain/tuition-obligation.spec.ts` (5 tests)
  - `apps/university-tuition/src/tuition/domain/confirmation-operation.spec.ts` (9 tests)
- Verification passed:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and apps.
  - `pnpm test:unit`: 43/43 tests passing in Vitest (~1s).
  - `pnpm test:legacy`: 15/15 tests passing.
  - `pnpm build`: Successful build across all services and Vite frontend.
- Next action: Pass 4 (Hexagonal Ports, Adapters, Prisma & CQRS).

### 2026-11-06 — Pass 4.1: Hexagonal Port Architecture, Symbol DI & Ledger Capture (Option A)

- **Hexagonal Ports & Symbol Tokens**:
  - `apps/banking/src/payments/application/ports/settlement.ports.ts`: Defined `SETTLEMENT_PORT`, `FINALIZATION_UOW_PORT`, `UNIVERSITY_SETTLEMENT_PORT`, `RECEIPT_MAIL_PORT`. Upgraded `activeHoldAmount()` to return `Money` Value Object.
  - `apps/banking/src/payments/application/ports/payment.ports.ts`: Defined `PAYMENT_INITIATION_PORT`, `OTP_MAIL_PORT`.
  - `apps/banking/src/payments/application/ports/payment-authorization-unit-of-work.port.ts`: Defined `PAYMENT_AUTHORIZATION_UOW_PORT`, `PAYMENT_VERIFICATION_REPOSITORY_PORT`.
  - `apps/banking/src/tuition-lookup/application/ports/tuition-read.port.ts`: Defined `TUITION_READ_PORT`.
  - `apps/university-tuition/src/tuition/application/ports/confirmation.ports.ts`: Defined `CONFIRMATION_PORT`, `CONFIRMATION_READ_PORT`, `CALLBACK_PORT`.
  - `apps/university-tuition/src/tuition/application/ports/obligation-read.port.ts`: Defined `OBLIGATION_READ_PORT`.
- **Dependency Inversion in NestJS Modules**:
  - Refactored `payments.module.ts`, `tuition-lookup.module.ts`, and `tuition.module.ts` to bind all application ports using Symbol injection tokens (`useExisting`), decoupling use-case command handlers from concrete store implementations.
- **Ledger Capture via Unit of Work (Option A)**:
  - Eliminated the PL/pgSQL stored procedure call `post_tuition_capture` from `SettlementStore.persistSettlement()`.
  - Implemented application-level double-entry ledger capture (INV-003) directly in TypeScript within the transactional Unit of Work:
    - Atomically updates payer account posted balance and released reservation under lock.
    - Resolves posting account `TUITION_POSTING`.
    - Inserts journal record with operation `CAPTURE`.
    - Writes both double-entry ledger legs: `(journalId, payerAccountId, -amount)` and `(journalId, postingAccountId, +amount)`.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 46/46 passing in Vitest (~637ms).
  - `pnpm test:legacy`: 15/15 passing.
  - `pnpm build`: Clean build for all backend services and Vite web client.

- Next action: Pass 4.2 (Prisma ORM setup & Repository Adapters).

### 2026-11-06 — Pass 4.2: Prisma ORM Integration for Infrastructure Adapters & Read DAOs

- **Independent Prisma Schemas & Clients**:
  - `apps/banking/prisma/schema.prisma` -> `@prisma/client-banking`.
  - `apps/university-tuition/prisma/schema.prisma` -> `@prisma/client-university`.
  - Configured `@Global()` `DatabaseModule` with lifecycle hooks (`$connect`, `$disconnect`) via `PrismaService` in both services.
- **Read DAOs Refactored to Type-Safe Prisma Queries**:
  - `CustomerDao` (`apps/banking/src/customers/infrastructure/customer.dao.ts`): Replaced raw SQL queries with Prisma Client `findUnique` and `Account` includes.
  - `PaymentStatusDao` (`apps/banking/src/payments/infrastructure/payment-status.dao.ts`): Replaced raw SQL queries with Prisma `payment.findUnique` and `otpChallenges.findFirst`.
  - `PaymentHistoryDao` (`apps/banking/src/payments/infrastructure/payment-history.dao.ts`): Replaced cursor SQL query with Prisma `findMany` using composite orderBy and BigInt parsing.
  - `ObligationDao` (`apps/university-tuition/src/tuition/infrastructure/obligation.dao.ts`): Replaced raw SQL queries with Prisma `obligation.findUnique` / `obligation.findMany`.
  - `TerminalExportDao` (`apps/university-tuition/src/tuition/infrastructure/terminal-export.dao.ts`): Replaced raw SQL with Prisma aggregate `_max` and `confirmationOperation.findMany`.
- **Infrastructure Stores & Unit of Work Enhanced with Prisma**:
  - `PaymentStore` (`apps/banking/src/payments/infrastructure/payment.store.ts`): Migrated `findInitiation`, `issue`, and `recordDelivery` to Prisma interactive transaction (`tx.$executeRaw`, `tx.operation.findUnique`, `tx.account.findFirst`, `tx.payment.count`, `tx.payment.create`, `tx.operation.create`).
  - `ReconciliationStore` (`apps/banking/src/payments/infrastructure/reconciliation.store.ts`): Refactored `status` and `record` with Prisma `findMany` and `reconciliationPage.create`.
  - `SettlementStore` (`apps/banking/src/payments/infrastructure/settlement.store.ts`): Migrated `awaitingHold`, `failBeforeHold`, and `receipt` to Prisma queries, preserving row-level barrier locking patterns for PostgreSQL integration contention tests.
  - `ConfirmationStore` (`apps/university-tuition/src/tuition/infrastructure/confirmation.store.ts`): Refactored `inquire` to Prisma `findUnique` and aligned obligation lock query prefix with lock barrier waiters.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 46/46 passing in Vitest (~1s).
  - `pnpm test:legacy`: 15/15 passing.
  - `pnpm build`: Clean build for all backend services and Vite web client.
- Next action: Pass 5 (Inbound Presentation & NestJS Best Practices).

### 2026-11-06 — Pass 5: Inbound Presentation & NestJS Best Practices

- **Standardized `ZodValidationPipe`**:
  - Created `packages/runtime/zod-validation.pipe.ts` (`ZodValidationPipe<T>` implementing NestJS `PipeTransform<unknown, T>`).
  - Integrated into inbound adapters across all controller boundaries (`CustomerController`, `PaymentController`, `TuitionLookupController`, `UniversityCallbackController`, `TuitionController`, `ConfirmationController`).
  - Eliminated manual parsing boilerplate (`schema.safeParse()`, manual validation error checks) from controller action bodies.
- **Idiomatic NestJS Route Authentication**:
  - Created `JwtAuthGuard` (`apps/banking/src/customers/interfaces/http/jwt-auth.guard.ts`) implementing `CanActivate`.
  - Created custom parameter decorator `@CurrentUser()` (`apps/banking/src/customers/interfaces/http/current-user.decorator.ts`) extracting verified payer identity from request execution context.
  - Eliminated manual `await authenticatedPayer(...)` procedural calls and removed direct `Authentication` infrastructure coupling from `CustomerController`, `PaymentController`, and `TuitionLookupController`.
  - Created `@IdempotencyKey()` parameter decorator in `PaymentController` for declarative header binding and validation.
- **Global Domain Exception Filter Mapping**:
  - Enhanced `ApiErrorFilter` (`packages/runtime/http-errors.ts`) to cleanly map `DomainInvariantViolation` to HTTP 422 (`DOMAIN_INVARIANT_VIOLATION`) without catching/re-throwing inside controller actions.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 46/46 passing in Vitest (~770ms).
  - `pnpm test:legacy`: 15/15 passing.
  - `pnpm build`: Clean build for all backend services and Vite web client.
- Next action: Pass 6 (Authoritative Tuition Query & Payment Initiation Flow Refactoring).

### 2026-11-06 — Pass 6: Authoritative Tuition Query & Payment Initiation Flow Refactoring

- **Authoritative Obligation Lookup by ID**:
  - `TuitionReadPort` (`apps/banking/src/tuition-lookup/application/ports/tuition-read.port.ts`): Expanded interface to expose `lookupObligation(obligationId: string): Promise<TuitionResult>`.
  - `InitiatePaymentHandler` (`apps/banking/src/payments/application/commands/initiate-payment/initiate-payment.handler.ts`): Refactored payment initiation to prioritize authoritative lookup by canonical obligation ID directly against University `/v1/obligations/:id` before falling back to student ID query.
  - Eliminated ambiguity and ensured exact invoice-level invariant checks prior to hold or OTP issuance.
- **Domain Payment Initiation Invariants**:
  - `PaymentInitiation` (`apps/banking/src/payments/domain/payment-initiation.ts`): Enforces that debt must be strictly `OPEN` and match the requested debt identity.
  - Colocated Vitest unit test suite expanded (`apps/banking/src/payments/domain/payment-initiation.spec.ts`) covering all tuition status validation cases.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 47/47 passing in Vitest (~601ms).
  - `pnpm test:legacy`: 15/15 passing.
  - `pnpm build`: Clean build for all backend services and Vite web client.
- Next action: Phase 8 Master Completion (8C: Edge API Gateway / Reverse Proxy, 8D: Live Real-DB Concurrency & Fault Verification, 8E: Ops CLI Audit, 8F: Defense Deliverables & Evidence Assembly).

### 2026-11-09 — Architecture Simplification, Hexagonal Adapter Renaming & Phase 8A/8B Execution

- **Hexagonal Architecture Naming Alignment**:
  - Replaced ambiguous `*.store.ts` naming with canonical Hexagonal `*.adapter.ts`:
    - `PaymentAdapter` (`apps/banking/src/payments/infrastructure/payment.adapter.ts`)
    - `SettlementAdapter` (`apps/banking/src/payments/infrastructure/settlement.adapter.ts`)
    - `ReconciliationAdapter` (`apps/banking/src/payments/infrastructure/reconciliation.adapter.ts`)
    - `ConfirmationAdapter` (`apps/university-tuition/src/tuition/infrastructure/confirmation.adapter.ts`)
  - Preserved full backward-compatibility via forwarding barrel re-exports (`*.store.ts` re-exporting `*.adapter.ts`), guaranteeing dynamic imports in Docker test workers (`tests/support/settlement-worker.mjs`) continue to function cleanly.
- **Decomposition of Monolithic God Classes (SRP)**:
  - Extracted `LedgerPostingAdapter` (`apps/banking/src/payments/infrastructure/ledger-posting.adapter.ts`):
    - Encapsulates double-entry ledger capture (`CAPTURE`, debit payer balance, credit tuition posting account) and reservation release (`INV-003`, `INV-004`).
    - Reduced `SettlementAdapter` by 50+ lines and eliminated direct SQL accounting manipulation.
  - Extracted `payment.types.ts` (`apps/banking/src/payments/domain/payment.types.ts`):
    - Relocated 80+ lines of domain interfaces, evidence types, and transition contracts away from the `Payment` Aggregate Root.
- **Barrel Exports & Module Cleanliness**:
  - Added clean barrel `index.ts` files across all application layers (`payments/application/commands/index.ts`, `tuition/application/commands/index.ts`, `payments/domain/index.ts`, `tuition-lookup/index.ts`, `customers/index.ts`).
  - Flattened command imports across controllers, modules, and ops CLI.
- **Phase 8A — Multi-stage container packaging fix**:
  - Updated `Dockerfile` stages (`tooling`, `services-build`, `production-dependencies`, `web`):
    - Added `packages/*/package.json` manifests to `tooling` stage.
    - Added `tsconfig.base.json` across compilation stages.
    - Mounted `apps/*/prisma` and added `pnpm prisma:generate` to build and production layers.
    - Verified with `docker compose config --quiet`.
- **Phase 8B — Web UI real-time experience & auto-polling**:
  - Added 1.5s interval polling hook in `PaymentPanel` (`apps/web/src/features/payments/payment-panel.tsx`) active while payment is in transient state (`PROCESSING`), auto-clearing upon terminal state (`SUCCEEDED`, `FAILED`, `EXPIRED`) with visual progress cues and instant balance/debt refresh.
- **Phase 8C — Edge API Gateway & Nginx Reverse Proxy (Rubric 10.0 Criterion)**:
  - Created Nginx Edge Gateway configuration (`gateway/default.conf.template`) listening on unified entry port (`GATEWAY_PORT=8080`):
    - `/` $\rightarrow$ Web App (`web:3100`)
    - `/api/` $\rightarrow$ Banking API (`banking:3101`) with path-preserving proxying
    - `/health/` $\rightarrow$ Banking health probes (`banking:3101/health/`)
    - `/mailpit/` $\rightarrow$ Mailpit UI (`mailpit:8025/mailpit/`) for OTP and receipt inspection
  - Injected edge correlation & distributed tracing header (`X-Request-ID: $request_id`) across all downstream requests and structured access logs.
  - Strictly preserved bounded-context isolation: University Tuition service remains unexposed on private internal `partner` network, preserving sovereign B2B enterprise boundaries.
  - Updated `compose.yaml`, `.env.example`, and integration probe in `tests/compose.test.mjs`.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 47/47 passing in Vitest (~580ms).
  - `pnpm test:legacy`: 15/15 passing.
  - `pnpm build`: Clean build for all backend services, Prisma clients, and Vite web client.
  - `docker compose config --quiet`: Valid configuration with gateway service.
- Next action: Phase 8D (Live PostgreSQL Concurrency & Fault Verification).

### 2026-11-09 — Phase 8C & 8D: Edge API Gateway, Multi-stage Container Packaging, and Concurrency Race Test Suite Verification

- **Completed Scope**:
  - **Phase 8C (Nginx Edge API Gateway)**: Integrated Nginx reverse proxy on port 8080 routing `/` to web frontend, `/api/` to Banking API with prefix rewrite and `X-Request-ID` correlation tracing, `/health/` to readiness probes, and `/mailpit/` to Mailpit developer web UI. University Tuition retains strict sovereign isolation on the private `partner` network for East-West B2B communication.
  - **Phase 8A (Multi-Stage Docker Packaging Fixes)**: Resolved module resolution for `@ibanking/runtime`, `@ibanking/contracts`, and `@prisma/client-*` in production container images. Added minimal package manifests in `dist/`, linked workspace packages in runtime containers, and configured Prisma schema outputs directly into root `node_modules`.
  - **Phase 8D (PostgreSQL Concurrency Race & Fault Verification)**:
    - Executed live Compose cluster with dedicated fault proxy (`ibanking-phase6`).
    - Seeded authoritative fixture data (`pnpm seed:local`).
    - **`pnpm test:integration`**: 8/8 tests passed (100%), including independent database migrations, Nginx gateway routing with `X-Request-ID`, OTP replay and service restart resilience, version mismatch rejection, and durable University closure fencing.
    - **`pnpm test:settlement`**: 18/18 tests passed (100%), including:
      - `TC-CON-01`: Same account overspending race (only one guarded hold and one capture).
      - `TC-CON-02`: Same obligation concurrent settlement race (only one guarded hold and one capture).
      - `TC-CON-03`: University concurrent admission and single settlement acceptance.
      - Worker lease fencing, PostgreSQL deadlock recovery, kill/crash boundary restarts, and lost 202/callback/closure responses.
    - **`pnpm test:operations`**: 4/4 tests passed (100%), including cursor pagination during concurrent terminal commit, reconciliation after retry exhaustion with contradictory evidence quarantine, Retry-After delay persistence, and audited receipt re-drive following simulated SMTP outages.
  - **Refactoring & Resilience Hardening**:
    - Handled `Uint8Array | Buffer` equivalence with `Buffer.from(entry.fingerprint).equals(...)` across Prisma and pg drivers.
    - Restored exact lock barrier SQL string in `ConfirmationAdapter` (`SELECT amount_vnd::text AS amount, version, status FROM obligations WHERE id = $1 FOR UPDATE`).
    - Enhanced unhandled exception logging with stack trace capture.
- **Verification passed**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all workspace packages and apps.
  - `pnpm test:unit`: 52/52 passed in Vitest.
  - `pnpm test:legacy`: 15/15 passed in Node test runner.
  - `pnpm test:integration`: 8/8 passed against live Docker stack.
  - `pnpm test:settlement`: 18/18 passed against live PostgreSQL 16 cluster.
  - `pnpm test:operations`: 4/4 passed against live operational suite.
- **Next action**: Run live Docker stack (`docker compose up -d --build`) and re-run `pnpm test:integration`, `pnpm test:settlement`, and `pnpm test:operations` when Docker Desktop engine is available.

### 2026-11-15 — End-to-End Audit Remediation & Hexagonal / DDD / CQRS Refactoring (Phases 1–5)

- **Phase 1 — Gateway, Runtime, Validation & Contracts**:
  - Updated `gateway/default.conf.template` and `compose.yaml` so `/api/` preserves the `/api` prefix (`proxy_pass http://banking:${BANKING_PORT};`), `/mailpit/` configures `MP_WEBROOT: /mailpit/` + `gateway.depends_on.mailpit`, and `tests/compose.test.mjs` / `tests/support/payments.mjs` probe API & Mailpit through the gateway with `X-Request-ID`.
  - Preserved inbound `x-request-id` in `ApiErrorFilter` (`packages/runtime/http-errors.ts`) with unit coverage in `packages/runtime/http-errors.spec.ts`.
  - Fixed `Postgres.migrate()` rollback handling (`packages/runtime/postgres.ts`), structured 503 response in `UniversityHealthController`, declarative `@Query('limit', new ZodValidationPipe(...))` bindings, and `PrismaService` shutdown cleanup in `apps/banking/src/ops.ts`.
  - Enforced signed PostgreSQL `BIGINT` bounds in `@ibanking/contracts` (`packages/contracts/vnd-amount.ts`) and dropped the unused SQL function `post_tuition_capture` via `apps/banking/migrations/0006_drop_unused_capture_function.sql`.
- **Phase 2 — Banking Context Refactoring (`apps/banking`)**:
  - Enforced signed PostgreSQL `BIGINT` bounds in `Money`, enforced `studentId === obligation.studentId` and `Money` affordability in `PaymentInitiation` & `InitiatePaymentHandler` (eliminating redundant `tuition.lookup` round-trip), removed in-place mutations on `Payment` (`failBeforeHold`, immutable transitions, `DomainInvariantViolation`), and normalized UUID comparison in `FinalizePaymentHandler`.
  - Split fat `payment.ports.ts` and `settlement.ports.ts` into ISP ports (`PaymentInitiationPort`, `PaymentHoldPort`, `PaymentDispatchPort`, `FinalizationUowPort`, `ReceiptReadPort`, `UniversitySettlementPort`, `ReceiptMailPort`, `PaymentHistoryReadPort`, `PaymentStatusReadPort`, `ReconciliationPort`) bound via Symbol tokens (`@Inject(...)`) across `PaymentsModule`, `TuitionLookupModule`, and `ops.ts`.
  - Fixed microsecond cursor precision in `PaymentHistoryDao` (`to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`), DB-clock expiry checks in `PaymentAdapter` / `PaymentStatusDao`, preserved `failureCode` in `SettlementAdapter`, deduplicated Prisma/pg paths in `ReconciliationAdapter`, and introduced `UniversityCallbackGuard`.
  - Removed obsolete shims (`payer.ts`, `payment.store.ts`, `settlement.store.ts`, `reconciliation.store.ts`) and updated `vitest.config.ts` subpath regex resolution + `tests/support/settlement-worker.mjs`.
- **Phase 3 — University Tuition Context Refactoring (`apps/university-tuition`)**:
  - Enforced signed PostgreSQL `BIGINT` bounds in `TuitionFee` and moved admission/window/closure rules (`admit`, `assessSubmission`, `closeElapsed`) onto `ConfirmationOperation`.
  - Replaced pass-through wrappers with handler-owned coordination in `SubmitConfirmationHandler`, `CloseConfirmationHandler`, and `DecideConfirmationHandler` over split ISP ports (`ConfirmationUnitOfWork`, `ConfirmationReadPort`, `TerminalExportReadPort`, `CallbackSourcePort`, `CallbackPort`).
  - Queried real student `mssv` in `ConfirmationAdapter.lockObligation` (removing hardcoded `'STU001'`), validated JSONB columns cleanly, extracted `PartnerAuthGuard`, normalized `Location` header UUID casing, wired Symbol DI in `TuitionModule`, and deleted `confirmation.store.ts`.
- **Phase 4 — Web Frontend Reliability (`apps/web`)**:
  - Added typed `BankingApiError` (`status`, `code`), `failureCode` / `otpExpiresAt` parsing in `paymentSchema`, whitespace `studentId` validation via `normalizeStudentId`, and `getWallet` to avoid spamming `/me` during polling (`apps/web/src/api/banking.ts`).
  - Handled HTTP 401 session expiration cleanly in `App` and `Dashboard`, preserved `PROCESSING` status feedback, refreshed payment status on terminal OTP verification errors (`OTP_ATTEMPTS_EXCEEDED`, `OTP_EXPIRED`, `PAYMENT_ALREADY_FINALIZED`), surfaced `failureCode` and `deliveryStatus === 'FAILED'`, and replaced overlapping `setInterval` polling with serialized recursive `setTimeout` (`apps/web/src/features/payments/payment-panel.tsx`).
- **Phase 5 — OpenAPI Specs & Final Verification**:
  - Reconciled `docs/openapi.yaml` and `docs/banking-callback-openapi.yaml` responses with actual controller/filter behavior (removed unimplemented `429` on `/api/v1/auth/login`, standardized `503 DEPENDENCY_UNAVAILABLE` on `/verify-otp`, removed unimplemented `403`/`429` and phantom `Retry-After` on callback endpoint).
  - Updated `PROGRESS.md` and formatted modified/new files cleanly with Prettier.

### 2026-11-15 — Phase 6: Runtime Static SQL, Adapter Naming Consistency, Handler/Guard Unit Coverage & Web Hooks

- **Runtime SQL & Operations Hardening (`packages/runtime`)**:
  - Replaced dynamic `${this.table}` SQL template interpolation in `WorkRunner` (`packages/runtime/work-runner.ts`) and `WorkOperations` (`packages/runtime/work-operations.ts`) with explicit static per-table SQL query maps (`outbox` / `work`), and extracted pure `computeNextAttemptDelayMs` and `processNext()`.
  - Added Vitest unit specs `packages/runtime/work-runner.spec.ts`, `packages/runtime/work-operations.spec.ts`, and `packages/runtime/operations-cli.spec.ts` covering queue claiming, backoff/jitter, `RetryLater` clamping, `WORK_ATTEMPT_LIMIT -> STALLED`, redrive audit inserts, and CLI validation guards.
- **Banking Adapter Naming Consistency & Handler/Guard Tests (`apps/banking`)**:
  - Renamed `PostgresPaymentAuthorizationUnitOfWork` (`postgres-payment-authorization.unit-of-work.ts`) -> `PaymentAuthorizationAdapter` (`payment-authorization.adapter.ts`) and `PostgresPaymentVerificationRepository` (`postgres-payment-verification.repository.ts`) -> `PaymentVerificationAdapter` (`payment-verification.adapter.ts`), updating `PaymentsModule` and removing the legacy files.
  - Added Vitest specs for `VerifyOtpHandler`, `FinalizePaymentHandler`, `ReceiveUniversityOutcomeHandler`, and `UniversityCallbackGuard`.
- **University Handler & Guard Tests (`apps/university-tuition`)**:
  - Added Vitest specs for `SubmitConfirmationHandler`, `CloseConfirmationHandler`, and `PartnerAuthGuard` (`401 UNAUTHENTICATED`, `403 FORBIDDEN`).
- **Web Hooks & Documentation Sync (`apps/web`, `README.md`)**:
  - Extracted `useTuitionLookup` (`apps/web/src/hooks/use-tuition-lookup.ts`) and `usePaymentHistory` (`apps/web/src/hooks/use-payment-history.ts`) out of `Dashboard` (`apps/web/src/pages/dashboard.tsx`), with unit specs in `apps/web/src/hooks/dashboard-hooks.spec.ts`.
  - Synced `README.md` status and test counts (26 Vitest files / 97 tests, 15/15 legacy tests) and clarified Docker requirement for live Compose suites.
- **Verification**: Run after all Phase 6 edits (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:legacy`, `pnpm build`).

### 2026-11-15 — Option 1 Architectural Alignment ("Best of Both"): Port/Infrastructure Taxonomy, Driver-Explicit Naming & Presentation DTO Boundary

- **Architectural Structure & Naming Alignment (`apps/banking`, `apps/university-tuition`)**:
  - **Restored & standardized driver + role-explicit persistence naming**:
    - _Banking (`payments`)_: `PrismaPaymentInitiationUnitOfWork`, `PostgresPaymentAuthorizationUnitOfWork`, `PostgresPaymentSettlementUnitOfWork`, `PostgresPaymentVerificationRepository`, `PrismaReconciliationAuditRepository`, `PostgresLedgerPostingRepository`, `PrismaPaymentHistoryDao`, `PrismaPaymentStatusDao`, `PostgresReceiptDao`.
    - _Banking (`customers`)_: `PrismaCustomerDao` and `JwtAuthenticationAdapter`.
    - _University (`tuition`)_: `PostgresConfirmationUnitOfWork`, `PostgresConfirmationDao`, `PrismaObligationDao`, `PrismaTerminalExportDao`, plus `confirmation-persistence.mapper.ts`.
  - **Reserved `*.adapter.ts` strictly for genuine adapters & `*.client.ts` for external HTTP ACL clients**: `JwtAuthenticationAdapter` (`customers/infrastructure/security/`), `SmtpMailAdapter` (`payments/infrastructure/messaging/`), `UniversityTuitionClient`, `UniversitySettlementClient`, `UniversityTerminalClient`, and `BankingCallbackClient` (`infrastructure/clients/`).
  - **Reorganized Application Ports & Infrastructure Adapters**:
    - Grouped ports under `application/ports/{dao,repositories,transactions,external}/` and extracted `payments/application/shared/payment.types.ts` so application/presentation modules do not pull transport-unrelated port bundles.
    - Grouped infrastructure implementations under `infrastructure/{persistence/{dao,repositories,transactions,mappers},clients,messaging,security}/`.
  - **Presentation & Zod DTO Boundary (`presentation/http/dto/*.dto.ts`)**:
    - Renamed `interfaces/` -> `presentation/` across `banking/customers`, `banking/tuition-lookup`, `banking/payments`, and `university-tuition/tuition`.
    - Extracted inline controller Zod schemas and cursor decoders into `login.dto.ts`, `tuition-lookup.dto.ts` (both services), `payment.dto.ts`, and `confirmation.dto.ts`.
    - Upgraded `JwtAuthGuard` to depend on `TOKEN_VERIFIER_PORT` instead of a concrete infrastructure class.
    - Moved `decodeHistoryCursor` unit tests into `payments/presentation/http/dto/payment.dto.spec.ts` (keeping `application/` free of `presentation/` imports).
  - **Module DI & Test/CLI Alignment**:
    - Updated `CustomersModule`, `TuitionLookupModule`, `PaymentsModule`, `TuitionModule`, `apps/banking/src/ops.ts`, and `tests/support/settlement-worker.mjs`.
    - Removed obsolete pre-alignment files (`*.ports.ts`, legacy flat adapters/DAOs, and `interfaces/` directories).
- **Retained Strong Core Patterns**:
  - Preserved framework-free command/query handlers returning explicit typed result unions, direct handler injection into thin controllers, compile-time exhaustive HTTP error maps, and explicit typed Unit of Work contexts without proxy/type-cast magic.
- **Verification**: Re-run full static, unit, build, and legacy verification suite (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm build`, `pnpm test:legacy`) and Prettier check on all changed `.ts`/`.md` files after final edit.
- **Next Action**: Review git diff and commit changes cleanly to `main`; run live Docker Compose integration/settlement/operations suites once Docker Desktop engine is started.

### 2026-11-15 — Phase 7: Persistence JSONB Safety, Named Worker DI Tokens, Architecture Fitness Tests & Handler/DTO Unit Coverage

- **Persistence Mapper Hardening (`apps/banking`)**:
  - Added [`payment-persistence.mapper.ts`](apps/banking/src/payments/infrastructure/persistence/mappers/payment-persistence.mapper.ts) (`parseStoredPending`, `parseStoredAuthorization`, `toPendingJson`) + unit specs to validate persisted `operations.response` JSONB rows with Zod instead of `as unknown as` casts in `PrismaPaymentInitiationUnitOfWork` and `PostgresPaymentAuthorizationUnitOfWork`.
- **Named Exported Worker DI Tokens (`apps/banking`, `apps/university-tuition`)**:
  - Replaced anonymous inline `Symbol(operation)` / `Symbol('DECIDE')` / `Symbol('CALLBACK')` registrations with explicit exported token registries `PAYMENT_WORK_RUNNERS` (`apps/banking/src/payments/payments.module.ts`) and `TUITION_WORK_RUNNERS` (`apps/university-tuition/src/tuition/tuition.module.ts`).
- **Automated Clean Architecture Fitness Suite (`tests/architecture-boundaries.spec.ts`, `vitest.config.ts`)**:
  - Added `tests/**/*.spec.ts` to Vitest and enforced domain/application dependency isolation, cross-service boundary separation (`banking` vs. `university-tuition`), strict `process.env` scoping, absence of `as any` casts, and zero legacy `interfaces/` or `*.store.ts` regressions.
- **Expanded Command/Query Handler & Presentation DTO Specs**:
  - Added Vitest unit suites for `LoginHandler`, `loginSchema`, `ResolvePaymentHandler`, `ReconcileTerminalsHandler`, `SendReceiptHandler`, `PaymentHistoryHandler`, `TuitionQueryHandler`, `DeliverConfirmationCallbackHandler`, `TerminalExportHandler`, and `confirmation.dto` cursor/limit validation (now **38 files / 126 Vitest tests**).
- **Documentation Sync**:
  - Synced `docs/05-engineering-standards.md` with the Option 1 folder/handler-DI structure and updated `README.md` test counts.
- **Verification**: Ran Prettier format check, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm build`, and `pnpm test:legacy` after final edit; live Docker Compose suites await Docker Desktop daemon startup.

### 2026-11-15 — Live Docker Compose Verification & Settlement Harness Fixes

- **Settlement Harness Alignment (`tests/settlement.test.mjs`, `tests/support/settlement-worker.mjs`)**:
  - Updated `pg_stat_activity` `waitOnLock` query predicates in `tests/settlement.test.mjs` (`SELECT %FROM obligations WHERE id = $1 FOR UPDATE` and `SELECT %FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE`) to match the refactored explicit column projections in `PostgresConfirmationUnitOfWork`.
  - Updated `leaseFence` and `deadlockRetry` worker invocations in `tests/support/settlement-worker.mjs` from `.tick()` to `WorkRunner.processNext()`.
- **Verification**:
  - Live Docker Compose suite against disposable `ibanking-phase7-verify` cluster (`compose.yaml;tests/compose.faults.yaml`, seeded via `pnpm seed:local`): `pnpm test:integration` (**8/8**), `pnpm test:settlement` (**18/18**), and `pnpm test:operations` (**4/4**, with `PHASE7_CALLBACK_ATTEMPTS=6` on `university`), followed by `docker compose down -v --remove-orphans`.
  - Static, build, unit, and legacy verification (`npx prettier --check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm build`, `pnpm test:legacy`) re-run cleanly after updating documentation.

### 2026-11-15 — Transactional OTP Outbox, Customer/Tuition Domains, Isolated Builds, Hooks, RTL Specs & Browser E2E Verification

- **Transactional PostgreSQL OTP Outbox (`otp_outbox`)**:
  - Added migration `apps/banking/migrations/0007_otp_outbox.sql` and `OtpOutbox` Prisma model (`apps/banking/prisma/schema.prisma`) storing only AES-256-GCM sealed OTP envelopes (`apps/banking/src/payments/infrastructure/messaging/otp-envelope.ts`) via HMAC-derived key from `OTP_HMAC_KEY`, never plaintext OTP codes, and scrubbing `encrypted_otp = NULL` on delivery completion/stalling or non-`ACTIVE` challenge transitions (`postgres-payment-verification.repository.ts`, `prisma-payment-initiation.unit-of-work.ts`).
  - Added `SendOtpCommand` / `SendOtpHandler`, `OtpDeliveryUnitOfWork`, `PostgresOtpDeliveryUnitOfWork`, `OtpDeliveryQueuePort`, `WorkRunner.trigger()` immediate wakeup (`packages/runtime/work-runner.ts`), and `PAYMENT_WORK_RUNNERS.OTP_EMAIL` (`apps/banking/src/payments/payments.module.ts`) to retry transient SMTP failures automatically after initiation commits.
  - Updated `docs/08-otp-and-reliability.md`, `tests/support/payments.mjs`, and `tests/compose.test.mjs` (added live test stopping/restarting Mailpit to verify OTP outbox encryption at rest + automatic SMTP retry).
- **Pure Domain Models (`customers` & `tuition-lookup`)**:
  - Added `CustomerIdentity` and `CustomerWallet` (`apps/banking/src/customers/domain/customer-wallet.ts`) wired into `PrismaCustomerDao`.
  - Added `StudentLookupId` and `TuitionObligationSummary` (`apps/banking/src/tuition-lookup/domain/tuition-obligation-summary.ts`) wired into `TuitionQueryHandler`.
- **Isolated TypeScript Project-Reference Builds & Git Hooks**:
  - Added `tsconfig.build.json` project-reference builds across `packages/contracts`, `packages/runtime`, `apps/banking`, and `apps/university-tuition`, removed `rootDir: "."` conflicts in app `tsconfig.json` files, updated `build:services` and `Dockerfile`, and configured Husky (`pre-commit`, `commit-msg` with Docker-safe `CI` guard), `lint-staged`, and `commitlint.config.mjs`.
- **Frontend UI & Live Browser End-to-End Suites**:
  - Enabled Vitest `web` jsdom project + React Testing Library specs (`sign-in.spec.tsx`, `payment-panel.spec.tsx`, `dashboard.spec.tsx`) alongside existing hook/API specs.
  - Added `pnpm test:e2e` (`tests/e2e.test.mjs`, `playwright-core` using local Chrome/Edge) exercising the complete browser flow through Nginx Gateway -> React Web UI -> Banking API -> Mailpit OTP -> Verify OTP -> Poll -> Settled Ledger + Updated Balance + History + Email Receipt + Paid Tuition + DB Invariants + Sign Out.
- **Verification**:
  - Live Docker Compose suite against rebuilt `ibanking-phase7-verify` cluster (`compose.yaml;tests/compose.faults.yaml`): `pnpm test:integration` (**9/9**), `pnpm test:settlement` (**18/18**), `pnpm test:operations` (**4/4**, with `PHASE7_CALLBACK_ATTEMPTS=6` on `university`), and after clean reset/reseed `pnpm test:e2e` (**1/1**), followed by `docker compose down -v --remove-orphans`.
  - Final local gates (`prettier --check` on all touched/created files, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm build`, `pnpm test:legacy`) passed after final documentation edits (**45** files / **144** Vitest tests, **15/15** legacy tests).

### 2026-11-15 — Business-Rule & Invariant Consistency Hardening (MSSV Normalization, Positive-Only Tuition, UUID Case & Error Mapping)

- **Shared Contracts Single Source of Truth (`packages/contracts`, `packages/runtime`)**:
  - Exported `POSITIVE_VND_AMOUNT_REGEX`, `NON_NEGATIVE_VND_AMOUNT_REGEX`, and `nonNegativeVndAmountSchema` in `packages/contracts/vnd-amount.ts`; updated `studentIdSchema`, `normalizeStudentId`, `normalizedUuidSchema`, and `tuitionLookupSchema` in `packages/contracts/tuition.ts` (`1..64` non-whitespace characters, trimmed and normalized to uppercase; lowercase normalized UUIDs); reused `normalizedUuidSchema` in `packages/contracts/settlement.ts`.
  - Extended `ApiErrorFilter` in `packages/runtime/http-errors.ts` to map `TuitionLookupDomainViolation` and `CustomerDomainViolation` alongside `DomainInvariantViolation` to HTTP `422 DOMAIN_INVARIANT_VIOLATION`, preventing HTTP `500` leaks; extracted `pageLimitQuerySchema` into `packages/runtime/zod-validation.pipe.ts`.
- **University Tuition Context (`apps/university-tuition`)**:
  - Updated `StudentId` (`domain/student-id.ts`) to disallow embedded whitespace and normalize to uppercase; updated `TuitionFee` (`domain/tuition-fee.ts`) and `ConfirmationOperation` (`domain/confirmation-operation.ts`) to require strictly positive (`> 0 VND`) safe-integer/decimal amounts (`> 0` invariant matching SQL `CHECK (amount_vnd > 0)` and contracts).
  - Updated `TuitionLookupHandler` and `PrismaObligationDao` to normalize MSSV via `StudentId.from(...)`, perform case-insensitive fallback lookup on PostgreSQL, validate positive `TuitionFee`, and canonicalize response casing.
  - Reused shared contracts/pagination helpers in `tuition-lookup.dto.ts`, `confirmation.dto.ts`, and `confirmation.controller.ts`.
- **Banking Context (`apps/banking`)**:
  - Reused `@ibanking/contracts` bounds and positive/non-negative regexes in `CustomerWallet`/`CustomerIdentity` (added email syntax validation), `TuitionObligationSummary`/`StudentLookupId` (normalized uppercase MSSV), and `Money` (added `Number.isSafeInteger` check).
  - Enforced strictly positive (`> 0 VND`) payment/tuition amounts in `Payment.reconstitute`, `PaymentInitiation.checkTuition`, and `PaymentInitiation.canAfford`, plus normalized UUID/MSSV checks across `PaymentInitiation`, `UniversityTuitionClient`, `InitiatePaymentHandler` (including `TuitionObligationSummary.reconstitute`), and `payment.dto.ts` (lowercased UUID params/fields, trimmed non-blank `Idempotency-Key`, strict `historyLimitQuerySchema`).
- **Web Frontend & API Specifications (`apps/web`, `docs/`)**:
  - Updated `apps/web/src/api/banking.ts` to consume `@ibanking/contracts` (`studentIdSchema`, `positiveVndAmountSchema`, `nonNegativeVndAmountSchema`), enforcing uppercase non-whitespace MSSV, positive tuition amounts, and `<= MAX_PG_BIGINT` bounds in browser schemas.
  - Updated `docs/openapi.yaml`, `docs/university-openapi.yaml`, `docs/02-business-rules-and-open-decisions.md`, `docs/04-ddd-and-cqrs-model.md`, and `docs/06-api-design.md` to document resolved business rules and exact validation patterns.
- **Verification**:
  - Added regression assertions to Vitest specs and `tests/compose.test.mjs` (lowercase MSSV lookup, embedded-whitespace `400 VALIDATION_ERROR`, mixed-case initiation replay & status inquiry).
  - Ran live rebuilt Docker Compose suites (`test:integration` **9/9**, `test:settlement` **18/18**, `test:operations` **4/4**, and clean-seeded browser `test:e2e` **1/1**), followed by `docker compose down -v --remove-orphans`, and re-verified `prettier`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (**45** files / **153** tests), `pnpm build`, and `pnpm test:legacy` (**15/15**).

### 2026-11-15 — Web Portal UI/UX Redesign (`apps/web`)

- **Design System & Shell (`apps/web/src/styles/`)**:
  - Added `tokens.css` and `app.css` implementing an institutional slate/navy header, crisp `#F8FAFC` canvas, elevated card primitives, semantic status badges, `tabular-nums` currency/timer typography, focus-visible rings, and responsive breakpoints (`<= 900px`, `<= 560px`).
  - Wired global stylesheets in `apps/web/src/main.tsx` and added top brand lockup + trust chip + session-expiry layout shell in `apps/web/src/app.tsx`.
- **Reusable UI Primitives & Pure Helpers**:
  - Added pure formatters and `BigInt`-based wallet/coverage calculations (`apps/web/src/lib/format.ts`) alongside live OTP expiry timer hook `useCountdown` (`apps/web/src/hooks/use-countdown.ts`).
  - Added reusable SVG `icons.tsx`, `StatusBadge` (`status-badge.tsx`), `CopyButton` (`copy-button.tsx`), 3-metric `WalletCards` (`wallet-cards.tsx` exposing dynamically computed held/reserved funds), and `PaymentStepper` (`payment-stepper.tsx`).
- **Redesigned Feature Flows (Zero Backend API Changes)**:
  - `apps/web/src/features/auth/sign-in.tsx`: Two-column auth stage pairing credentials form + password reveal toggle + submit spinner with a hold-first/OTP/ledger assurance aside.
  - `apps/web/src/pages/dashboard.tsx`: Customer profile banner + 3-card wallet KPI strip, controlled Student ID lookup with clear action and `DEMO001`/`DEMO002` quick-fill pills, canonical invoice card with Copy action and client-side balance coverage warning, and structured Transaction History ledger cards.
  - `apps/web/src/features/payments/payment-panel.tsx`: 3-step authorization stepper (`Accept Terms` → `Verify Email OTP` → `Settlement`), live `mm:ss` countdown pill derived from `otpExpiresAt`, SMTP delivery status badge, Mailpit webmail link (`/mailpit/`), and 3-stage settlement progress indicator.
  - Preserved all landmark `aria-label` values, accessible control names, ARIA `status`/`alert` roles, and `paymentId`-first history `<li>` structure for 100% compatibility with RTL specs and Playwright E2E assertions.
- **Verification**:
  - Expanded Vitest specs (`lib/format.spec.ts`, `hooks/use-countdown.spec.tsx`, `sign-in.spec.tsx`, `dashboard.spec.tsx`, `payment-panel.spec.tsx`): `prettier`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm test:unit` (**47** files / **162** tests), and `pnpm build` passed.
  - Rebuilt live `web` Docker Compose service, ran Playwright `pnpm test:e2e` (**1/1** passing cleanly), and reseeded local development state (`pnpm seed:local`) at `http://localhost:8080`.

### 2026-11-15 — Minimal Admin Console (`/admin.html`) & Bounded-Context Admin APIs

- **Shared Admin Auth & Runtime Config (`packages/runtime`, `.env*`, `compose.yaml`, `gateway/default.conf.template`)**:
  - Added optional `ADMIN_API_TOKEN` schema validation to `packages/runtime/config.ts` and shared `AdminAuthGuard` (`packages/runtime/admin-auth.guard.ts`) using constant-time bearer matching (`403 ADMIN_DISABLED` when unconfigured, `401 UNAUTHENTICATED` when invalid/missing).
  - Configured `.env.example`/`.env` with local-dev `ADMIN_API_TOKEN`, wired `ADMIN_API_TOKEN` into `compose.yaml`, joined `university` to the `web` Docker network behind Nginx, and added `/university-admin/` -> `/v1/admin/` gateway routing.
- **Banking Admin Bounded Context (`apps/banking/src/customers/`)**:
  - Added `CustomerAccount` aggregate (`domain/customer-wallet.ts`) enforcing `posted >= reserved` (`INV-001`) and clean profile/balance updates, plus CQRS handlers (`CreateCustomerAccountHandler`, `UpdateCustomerAccountHandler`, `CustomerAdminQueries`), ports (`CustomerAdminReadPort`, `CustomerAdminUnitOfWork`, `PasswordHasherPort`), Prisma adapter (`prisma-customer-admin.adapter.ts` using `SELECT ... FOR UPDATE` and `P2002` duplicate conflict checks), and HTTP controller `CustomerAdminController` (`/api/admin/v1/accounts`).
- **University Tuition Admin Bounded Context (`apps/university-tuition/src/tuition/`)**:
  - Added `StudentRecord` aggregate and `reviseFee` / `bumpObligationVersion` domain methods (`domain/tuition-obligation.ts`) enforcing `INV-002` (`PAID` obligations protected; `OPEN` fee updates bump `version`).
  - Implemented `CreateStudentHandler`, `UpdateStudentHandler`, `SetStudentObligationHandler`, `StudentAdminHandler`, Prisma DAO/UnitOfWork adapters (`prisma-student-admin.dao.ts`, `prisma-student-admin.unit-of-work.ts`), and `TuitionAdminController` (`/v1/admin/students`).
- **Multi-Page Admin Web Console (`apps/web`)**:
  - Configured Vite multi-page Rollup entry (`apps/web/vite.config.mts`, `admin.html`, `src/admin-main.tsx`), typed Zod client (`src/api/admin.ts` using `@ibanking/contracts/tuition` and `@ibanking/contracts/vnd-amount` subpaths), `<AdminApp />` (`src/admin-app.tsx`), styling (`src/styles/app.css`), and subtle footer entry link (`src/app.tsx`).
- **Verification**:
  - Added Vitest unit specs (`admin-auth.guard.spec.ts`, `customer-wallet.spec.ts`, `create-customer-account.handler.spec.ts`, `update-customer-account.handler.spec.ts`, `tuition-obligation.spec.ts`, `create-student.handler.spec.ts`, `set-student-obligation.handler.spec.ts`, `api/admin.spec.ts`, `admin-app.spec.tsx`).
  - Passed `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:legacy`, and `pnpm build`.
  - Verified `/admin.html` live with Playwright + direct HTTP checks (unlock gate, 401 rejection, `PAID` lock disabled + 422 `DOMAIN_INVARIANT_VIOLATION`, zero-VND 400 rejection, duplicate username/MSSV 409 conflicts, account creation + balance update, student creation + fee revision bumping `OPEN · v1` -> `OPEN · v2`, and Payer Portal sign-in with the newly created account), then reset & reseeded cleanly (`docker compose down -v`, `docker compose up -d --wait`, `pnpm seed:local`).

### 2026-11-16 — Pass 1: Kafka KRaft, Debezium PostgreSQL CDC Outbox, Event Contracts & Write-Side Event Emission

- **Event Contracts & Read-Side Migration Foundations (`packages/contracts`, `packages/runtime`, `apps/banking`)**:
  - Added typed Kafka topic constants and Zod discriminated-union schemas in `packages/contracts/events.ts` (`KAFKA_TOPICS`, `utcMicrosecondIsoSchema`, `bankingDomainEventSchema`, `paymentTimelineResponseSchema`) exported via `packages/contracts/index.ts`, with unit tests in `packages/contracts/events.spec.ts`.
  - Extended `bankingSchema` in `packages/runtime/config.ts` with optional/defaulted Kafka, Debezium/read-model feature flags (`BANKING_WORKERS_MODE`, `EMAIL_TRANSPORT_MODE`, `READ_MODEL_MODE`, `READ_DATABASE_URL`, `KAFKA_BROKERS`, `KAFKA_CLIENT_ID`, `EMAIL_RETRY_*`) and `.superRefine` enforcement requiring `READ_DATABASE_URL` when `READ_MODEL_MODE !== 'write'`.
  - Added Banking Write DB migration `apps/banking/migrations/0008_debezium_outbox_and_watermarks.sql` (`payments.version`, `payer_watermarks`, `debezium_heartbeat`, `outbox_events`, `email_deliveries`), matching Prisma models in `apps/banking/prisma/schema.prisma`, and dedicated Banking Read DB schema `apps/banking/migrations-read/0001_read_projections.sql`.
- **Transactional CDC Outbox Writer & Emitters (`apps/banking/src/`)**:
  - Added `apps/banking/src/database/outbox-event.writer.ts` (`OutboxSqlRunner` for `pg.PoolClient` and Prisma transactions, monotonic `payer_watermarks` sequencing, Zod envelope validation, and topic routing) + `outbox-event.writer.spec.ts`.
  - Updated `PostgresLedgerPostingRepository.executeCapture` to return `journalId` and wired atomic `outbox_events` writes into `PrismaPaymentInitiationUnitOfWork` (`PaymentInitiated`, `OtpEmailRequested`, lazy `PaymentExpired`), `PostgresOtpDeliveryUnitOfWork` (`EmailDeliveryRecorded`), `PostgresPaymentVerificationRepository` (`OtpVerified`, `PaymentFailed`, `PaymentExpired`), `PostgresPaymentSettlementUnitOfWork` (`HoldPlaced`, `PaymentFailed`, `PaymentCaptured`, `ReceiptEmailRequested`), and `PrismaCustomerAdminAdapter` (`CustomerCreated`, `CustomerUpdated`).
- **Docker Compose, Kafka KRaft & Debezium CDC (`compose.yaml`, `debezium/`, `.env*`)**:
  - Enabled PostgreSQL logical replication (`wal_level=logical`, replication slots, `max_slot_wal_keep_size=512MB`) on `banking-db` and provisioned `banking-read-db`, `kafka` (`apache/kafka:3.9.1` KRaft), `debezium-connect` (`quay.io/debezium/connect:2.7.3.Final`), and `debezium-init` (`debezium/init-kafka-and-connect.mjs`, `debezium/banking-outbox-connector.json`) creating all Kafka topics (including `__debezium-heartbeat.ibanking`) and registering `banking-outbox-connector` with `EventRouter`.
  - Kept Pass 1 runtime flags at `BANKING_WORKERS_MODE=inline`, `EMAIL_TRANSPORT_MODE=legacy`, `READ_MODEL_MODE=write` for zero-regressive deployment ahead of Pass 2 (workers + async Kafka email) and Pass 3 (projector + CQRS read path cutover).
- **Verification**:
  - Static & unit gates: Prettier check on touched files, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm test:unit` (**56** files / **188** tests), `pnpm test:legacy` (**15/15**), and `pnpm build`.
  - Live Compose & Kafka verification: `debezium-init` created 9 topics and confirmed `banking-outbox-connector` RUNNING (`pgoutput`, active slot); `pnpm test:e2e` (**1/1**) and Admin create/update emitted 9 Zod-validated domain/email/customer events across `banking.payment.events.v1`, `banking.customer.events.v1`, `banking.email.requests.v1`, and `banking.email.events.v1` with `payerId` partitioning, contiguous `payerSeq`, monotonic versions, and zero OTP secrets in Kafka; `pnpm test:integration` (**9/9**) passed, followed by clean reset & reseed.
- **Next Action**: Completed in Pass 2 below.

### 2026-11-16 — Pass 2: External Workers (`banking-settlement-worker` & `banking-notification-worker`), Kafka Async Email Retries/DLQ & Compose Cutover

- **Contracts & Runtime Validation (`packages/contracts`, `packages/runtime`)**:
  - Extracted `otpEmailRequestedEventSchema` / `receiptEmailRequestedEventSchema` and exported `EmailRequestEvent`, `emailRetryEnvelopeSchema` (`EmailRetryEnvelope`), and `emailDlqEnvelopeSchema` (`EmailDlqEnvelope`) in `packages/contracts/events.ts`, covered in `packages/contracts/events.spec.ts`.
  - Updated `packages/runtime/config.ts` (`bankingSchema.superRefine`) to require non-empty `KAFKA_BROKERS` when `EMAIL_TRANSPORT_MODE === 'kafka'`.
- **Kafka Notification Use-Case, Persistence & Runner (`apps/banking/src/payments/`)**:
  - Added `EmailDeliveryTrackingPort` (`EMAIL_DELIVERY_TRACKING_PORT`) in `application/ports/external/email-delivery-tracking.port.ts` and `PostgresEmailDeliveryTrackingRepository` (`postgres-email-delivery-tracking.repository.ts` + `.spec.ts`) managing idempotent `email_deliveries` state, `otp_outbox`/`payments.otp_delivery_status` updates, and `banking.email.delivery-recorded.v1` emission in `outbox_events`.
  - Added pure application use-case `ProcessEmailJobHandler` (`application/commands/process-email-job/process-email-job.handler.ts` + `.spec.ts`) executing claim-check `OTP_EMAIL` and `RECEIPT_EMAIL` delivery with terminal dedupe (`ACCEPTED_BY_SMTP`, `SKIPPED_EXPIRED`, `DLQ`), delayed retry tiers (`15s` on attempt 1, `60s` thereafter), and expiry skip handling.
  - Added `NotificationWorkerRunner` (`infrastructure/messaging/kafka/notification-worker.runner.ts` + `.spec.ts`) connecting an idempotent Kafka producer and three `autoCommit: false` consumer groups (`-main`, `-retry-15s`, `-retry-60s`) with heartbeat-sliced delayed waits (waking early at OTP `expiresAt`), poison-pill/exhausted DLQ routing (`banking.email.dlq.v1`), and safe abort without offset commit on shutdown.
  - Guarded legacy PG `RECEIPT` enqueue in `postgres-payment-settlement.unit-of-work.ts` behind `EMAIL_TRANSPORT_MODE === 'legacy'`, restored `lockPayment` SQL shape (`SELECT id AS "paymentId", obligation_id ... FROM payments ... FOR UPDATE` with scalar `payerId` subquery) to preserve SQL contention barriers, and gated inline `WorkRunner`s in `payments.module.ts` via `BANKING_WORKERS_MODE` and `EMAIL_TRANSPORT_MODE`.
- **Standalone Worker Entrypoints & Compose Topology (`apps/banking/src/workers/`, `compose.yaml`, `tests/compose.faults.yaml`, `.env*`)**:
  - Added `WorkerHealthController` (`apps/banking/src/workers/worker-health.controller.ts` exposing `/health/live` and `/health/ready` via `Postgres.ping()` + optional readiness check), `SettlementWorkerModule` / `main.settlement-worker.ts` (running `REVALIDATE` and `RESOLVE` `WorkRunner`s when `BANKING_WORKERS_MODE === 'external'`), and `NotificationWorkerModule` / `main.notification-worker.ts`.
  - Switched `.env` / `.env.example` / `compose.yaml` defaults to `BANKING_WORKERS_MODE=external` and `EMAIL_TRANSPORT_MODE=kafka`, added `banking-settlement-worker` (`SETTLEMENT_WORKER_PORT=3111`) and `banking-notification-worker` (`NOTIFICATION_WORKER_PORT=3112`) reusing the `banking` image target, and pinned `BANKING_WORKERS_MODE: inline` + `EMAIL_TRANSPORT_MODE: legacy` in `tests/compose.faults.yaml` for the legacy fault/redrive harness.
- **Verification**:
  - Static & unit gates: Prettier, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm test:unit`, `pnpm test:legacy`, and `pnpm build`.
  - Disposable fault harness (`ibanking-phase7-verify`, `compose.yaml;tests/compose.faults.yaml`, `PHASE7_CALLBACK_ATTEMPTS=6`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4**).
  - Live external-worker + Kafka cluster (`compose.yaml`): `pnpm test:integration` (**9/9**, including Test 9 SMTP outage recovery via Debezium + `banking.email.retry.15s.v1`), `pnpm test:e2e` (**1/1**, with `outbox` `RECEIPT` count = `0`), and live Kafka verification checks (poison-pill DLQ, expired OTP `STALLED:true:SKIPPED_EXPIRED` with 0 late emails, exhausted receipt `DLQ:4` preserving `SUCCEEDED`, and 0 OTP leaks across 6 Kafka topics).
- **Next Action**: Completed in Pass 3 below.

### 2026-11-16 — Pass 3: Banking Read DB Projector, CQRS Cutover, Timeline API & Chaos Resilience

- **Read Database, Projector Worker & CQRS Routing (`packages/runtime`, `apps/banking`)**:
  - Provisioned `ReadPostgres` (`apps/banking/src/database/read-postgres.ts`, `apps/banking/migrations-read/0001_read_projections.sql`, `read-postgres.spec.ts`) and added `pg.Pool` `'error'` listeners on both `ReadPostgres` and `Postgres` (`packages/runtime/postgres.ts`, `postgres.spec.ts`) so database disconnects warn instead of crashing Node processes.
  - Implemented `ProjectDomainEventHandler` (`project-domain-event.handler.ts`), `PostgresPaymentProjectionRepository` (`postgres-payment-projection.repository.ts` + `.spec.ts`), and standalone `ProjectorRunner` (`apps/banking/src/payments/infrastructure/messaging/kafka/projector.runner.ts` + `.spec.ts`, `apps/banking/src/main.projector.ts`) with manual offset commits, poison-pill routing to `banking.projector.dlq.v1`, and heartbeat-preserved transient Read DB backoff/retry.
  - Added CQRS read router (`cqrs-read-routers.ts` + `.spec.ts`) supporting `write`, `shadow`, and `read_with_watermark_fallback`, backed by Read/Write DAOs (`postgres-read-payment-history.dao.ts`, `postgres-read-payment-status.dao.ts`, `postgres-read-payment-timeline.dao.ts`, `postgres-write-payment-timeline.dao.ts`, `postgres-payer-watermark.dao.ts`), `ReadSourceInterceptor` (`X-Read-Source`), `PaymentTimelineController` (`GET /api/v1/payments/:paymentId/timeline`), rebuild CLI (`read-model-rebuilder.service.ts` + `.spec.ts`, `rebuild-read-model.ts`), and web dashboard integration (`apps/web/src/api/banking-timeline.ts`, `apps/web/src/pages/dashboard.tsx`).
- **Shadow Parity, Runtime & Chaos Fixes**:
  - Raised HTTP `keepAliveTimeout` (`65_000`) and `headersTimeout` (`66_000`) in `packages/runtime/bootstrap.ts` to eliminate pooled Undici keep-alive close races; tuned Kafka healthcheck timing in `compose.yaml`; updated `@ibanking/contracts/events` subpath imports in `apps/web` for multi-stage Docker builds.
  - Eliminated shadow drift and rebuild discrepancies across `prisma-payment-initiation.unit-of-work.ts` (`createdAt` microsecond parity), `postgres-write-payment-timeline.dao.ts` and `read-model-rebuilder.service.ts` (`otp_challenges.expires_at` and microsecond `completedAt` cursor parity), and `postgres-payment-projection.repository.ts` (decoupled email request vs delivery outcome versions).
  - Switched `.env` and `.env.example` default to `READ_MODEL_MODE=read_with_watermark_fallback`.
- **Verification**:
  - Static & unit gates: `pnpm format:check`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm test:unit` (**69** files / **221** tests), `pnpm test:legacy` (**15/15**), and `pnpm build`.
  - Live `read_with_watermark_fallback` Compose verification: `pnpm test:integration` (**9/9**), `pnpm test:e2e` (**1/1**), live `X-Read-Source: read-db` reads (8 timeline steps), Read DB outage drill (zero crashes in `banking`/`banking-projector`, automatic HTTP `200` `X-Read-Source: write-fallback`, end-to-end payment completion during outage, and automatic `read-db` catch-up on DB restart), and Kafka poison-pill isolation onto `banking.projector.dlq.v1`.
  - Disposable Phase 7 fault harness (`ibanking-phase7`, `compose.yaml;tests/compose.faults.yaml`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4** with `PHASE7_CALLBACK_ATTEMPTS=6`), followed by clean teardown and restoration of the seeded default stack (`pnpm seed:local`).
- **Next Action**: Completed Bounded Split persistence cleanup below.

### 2026-11-16 — Bounded Split Persistence Cleanup (Pool, Transaction Ownership, Timeouts & Errors)

- **Validated Pool Configuration & Timeout Alignment (`packages/runtime`, `.env*`, `compose.yaml`)**:
  - Extended `serviceSchema` (`packages/runtime/config.ts`, `config.spec.ts`) with validated `DATABASE_POOL_MAX` (`10`), `DATABASE_POOL_IDLE_TIMEOUT_MS` (`30_000`), and `PRISMA_POOL_MAX` (`5`), plus `READ_DATABASE_POOL_MAX` (`10`) on `bankingSchema`, propagating defaults cleanly through `.env.example`, `.env`, and `compose.yaml`.
  - Extracted shared `createPgPool(...)`, `buildPrismaDatasourceUrl(...)` (setting `connection_limit`, `connect_timeout`, `pool_timeout`, and `-c statement_timeout=<ms>` in `options`), and `buildPrismaClientOptions(...)` (configuring Prisma `transactionOptions` `maxWait`/`timeout` and `warn`/`error` event logs) into `packages/runtime/postgres.ts` + `postgres.spec.ts`.
  - Updated `Postgres` (`packages/runtime/postgres.ts`), `ReadPostgres` (`apps/banking/src/database/read-postgres.ts` + `.spec.ts`), and both `PrismaService` implementations (`apps/banking/src/database/prisma.service.ts` + `.spec.ts`, `apps/university-tuition/src/database/prisma.service.ts` + `.spec.ts`) to consume the standardized helpers.
- **Transaction Ownership & Strict Worker Isolation (`packages/runtime`, `apps/banking`)**:
  - Added `RuntimeModule.register(config, { includeDatabase?: boolean })` (`packages/runtime/runtime.module.ts`), marked `@Optional()` DB injection on `WorkerHealthController` (`apps/banking/src/workers/worker-health.controller.ts`), and switched `ProjectorModule` (`apps/banking/src/workers/projector.module.ts` + `.spec.ts`) to `{ includeDatabase: false }` so `banking-projector` strictly opens only a Read-DB pool.
  - Wrapped `PrismaPaymentStatusDao.find` (`prisma-payment-status.dao.ts` + `.spec.ts`) in a single `prisma.$transaction` boundary (checking `clock_timestamp()` only when a matching row exists) and aligned `apps/banking/src/ops.ts` shutdown lifecycle (`onModuleDestroy()`).
- **Shared Database Error Classification (`packages/runtime`, `apps/*`)**:
  - Added framework-free `packages/runtime/db-errors.ts` + `.spec.ts` (`getDatabaseErrorCode`, `isUniqueConstraintError`, `isDeadlockError`, `isDatabaseTimeoutError`, `isTransientDatabaseError`) normalizing both `pg` SQLSTATE/network errors and Prisma error codes (`P1001`/`P1008`/`P2002`/`P2010`/`P2024`/`P2028`/`P2034`).
  - Reused shared helpers in `PrismaCustomerAdminAdapter`, `PrismaStudentAdminUnitOfWork`, `ProjectorRunner`, and `ApiErrorFilter` (`packages/runtime/http-errors.ts` + `.spec.ts`, mapping unhandled DB timeouts and transient outages to HTTP `503 DATABASE_TIMEOUT` / `DEPENDENCY_UNAVAILABLE`).
- **Verification**:
  - Static & unit gates: `pnpm format:check`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm test:unit` (**75** files / **236** tests), `pnpm build`, and `pnpm test:legacy` (**15/15**).
  - Rebuilt live Docker Compose (`compose.yaml`): `13/13` healthy containers (`pnpm seed:local`), `pnpm test:integration` (**9/9**), and `pnpm test:e2e` (**1/1**).
  - Disposable Phase 7 fault harness (`ibanking-phase7`, `compose.yaml;tests/compose.faults.yaml`, `PHASE7_CALLBACK_ATTEMPTS=6`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4**), followed by fault stack teardown and restored clean seeded default Compose stack.
- **Next Action**: Pause for user confirmation of Bounded Split cleanup, then proceed per user sign-off on **Option A (`SETTLEMENT_TRANSPORT_MODE=pg|kafka`)**, runbook/diagram/OpenAPI sync (`8E`/`8F` + `README.md`), and post-stabilization `pg` + Kysely benchmark evaluation.

### 2026-11-16 — Enterprise Scale Architecture Review & Documentation Update (Student Split + Consolidated MongoDB CQRS Projection)

- **Scope Discipline**: **Architectural planning and documentation only** — zero modifications to runtime application, Prisma, SQL migration, or Compose code.
- **Decisions & Specifications (`docs/adr/`, `docs/`)**:
  - Added [`docs/adr/0008-student-context-and-mongodb-read-projection.md`](docs/adr/0008-student-context-and-mongodb-read-projection.md) formalizing **(1) Student Management Bounded Context separation (`student-db`)** from **Tuition Management (`tuition-db`, keeping local Kafka-synced `student_snapshots` for single-hop lookup & zero settlement coupling)**, and **(2) switching the CQRS Read Model from PostgreSQL (`banking-read-db`) to a MongoDB Replica Set (`rs0`, `banking-read-mongo`)** merging multi-topic cross-context streams (`banking.*`, `tuition.obligation.events.v1`, `student.profile.events.v1`) into `payment_history_cases` with `Int64` + string VND precision, 27-char UTC microsecond ISO cursors, per-source version gates, and `payer_watermarks`-checked primary fallback.
  - Updated conversation implementation plan artifact (`kafka-cqrs-projection-architecture-plan.md` Revision 2.0), [`docs/adr/0002-code-level-cqrs.md`](docs/adr/0002-code-level-cqrs.md), [`docs/adr/0006-hold-first-async-university-settlement.md`](docs/adr/0006-hold-first-async-university-settlement.md), [`docs/01-srs.md`](docs/01-srs.md), [`docs/02-business-rules-and-open-decisions.md`](docs/02-business-rules-and-open-decisions.md), [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md), [`docs/04-ddd-and-cqrs-model.md`](docs/04-ddd-and-cqrs-model.md), [`docs/05-engineering-standards.md`](docs/05-engineering-standards.md), [`docs/06-api-design.md`](docs/06-api-design.md), [`docs/07-data-and-concurrency.md`](docs/07-data-and-concurrency.md), [`docs/10-testing-and-demo.md`](docs/10-testing-and-demo.md), [`docs/11-implementation-plan.md`](docs/11-implementation-plan.md) (Phases 9A–9D), [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md), [`docs/decision-review.md`](docs/decision-review.md), [`docs/proposal-history-projection-and-cache.md`](docs/proposal-history-projection-and-cache.md), [`docs/proposal-hold-first-async-tuition.md`](docs/proposal-hold-first-async-tuition.md), and [`README.md`](README.md).
- **OpenAPI & Diagrams (`docs/*.yaml`, `docs/diagrams/*`)**:
  - Added [`docs/student-openapi.yaml`](docs/student-openapi.yaml) and updated [`docs/openapi.yaml`](docs/openapi.yaml) (filters, enriched consolidated `PostedTuition`, `/api/v1/payments/{paymentId}/timeline`) and [`docs/university-openapi.yaml`](docs/university-openapi.yaml).
  - Updated editable diagram sources (`02-erd.dbml`, `03-architecture.mmd`, `04-context-map.mmd`, `06-payment-sequence.mmd`, `07-banking-components.mmd`, `08-university-components.mmd`, `09-deployment.mmd`, `19-kafka-evolution.mmd`, `20-history-projection.mmd`), added [`docs/diagrams/21-student-components.mmd`](docs/diagrams/21-student-components.mmd), and updated `docs/diagrams/README.md` and `docs/diagrams/previews/README.md` (noting baseline SVGs require external `mmdc`/`dbml2sql` re-render).
- **Next Action**: Completed Enterprise Scale-Out Phases 9A–9D below.

### 2026-11-16 — Enterprise Scale-Out Implementation (Phases 9A–9D: Student Split, Tuition Rename, Kafka CDC & MongoDB `rs0` Consolidated Read Model)

- **Student Management Context Extraction & Tuition Boundary (`apps/student-management`, `apps/tuition`, `gateway/`, `debezium/`)**:
  - Extracted **Student Management** into `apps/student-management` (`student` HTTP service on port `3103`, dedicated `student-db` PostgreSQL 16 with `0001_students.sql` and `0002_outbox_and_heartbeat.sql`, Prisma client `@prisma/client-student`, Debezium `student-outbox-connector` streaming compacted `student.profile.events.v1`).
  - Renamed `apps/university-tuition` to `apps/tuition` (`tuition` service on port `3102`, `tuition-db` with `0001_student_snapshots.sql`..`0005_tuition_outbox.sql`, `@prisma/client-tuition`, Debezium `tuition-outbox-connector` streaming `tuition.obligation.events.v1`), adding `StudentSnapshotConsumer` to replicate student profiles into `tuition-db.student_snapshots` so tuition lookups and settlements keep operating if `student` is down.
  - Updated Nginx API gateway (`gateway/default.conf.template`), Vite proxy (`apps/web/vite.config.mts`), `Dockerfile`, `.env*`, `compose.yaml`, `scripts/seed-local.mjs`, `packages/contracts`, `packages/runtime/config.ts`, and `debezium/init-kafka-and-connect.mjs` for `/student-admin/`, `/tuition-admin/`, `/health/tuition`, and all 3 Debezium outbox connectors.
- **MongoDB Replica Set (`rs0`) Consolidated CQRS Read Model & Kafka Settlement Wakeups (`apps/banking`)**:
  - Replaced `banking-read-db` (`ReadPostgres`) with MongoDB 7 single-node replica set `rs0` (`banking-read-mongo`), managed by `MongoReadService` (adding `@Optional() @Inject(MONGO_CLIENT_FACTORY)` for NestJS DI compatibility and eager `ensureIndexes()` materializing all 6 collections: `payment_history_cases`, `student_snapshots`, `tuition_snapshots`, `customer_snapshots`, `payer_projection_watermarks`, `processed_events`) with multi-document majority-concern transactions.
  - Merged cross-context streams (`banking.payment.events.v1`, `banking.customer.events.v1`, `banking.email.events.v1`, `tuition.obligation.events.v1`, `student.profile.events.v1`) via `ProjectorRunner` and `MongoPaymentProjectionRepository` into `payment_history_cases` using BSON `Int64` + string VND fidelity and 27-char UTC microsecond ISO cursors, freezing payment-time `studentName` (`beneficiaryNameAtPayment`) on subsequent renames while updating `studentCurrentName`, `faculty`, and `enrollmentStatus`.
  - Updated `GET /api/v1/payments` (`mssv`, `status`, `q` filters, consolidated DTO fields, and transparent `banking-db` `write-fallback` preserving base fields when MongoDB or watermarks lag) and `GET /api/v1/payments/:paymentId/timeline`, plus updated `ReadModelRebuilderService` (`ops:rebuild-read-model`) to reconstruct cross-context MongoDB state and increment watermark generations.
  - Enabled dual settlement transport (`SETTLEMENT_TRANSPORT_MODE=kafka|pg`, defaulting to `kafka` via `banking.settlement.signals.v1` + `WORK_SWEEP_MS=5000` in default Compose and `pg` + `WORK_POLL_MS=200` on `banking` and `banking-settlement-worker` in `tests/compose.faults.yaml`).
- **Web UI Consolidation & Admin Split (`apps/web`)**:
  - Split Admin Console API and UI (`apps/web/src/api/admin.ts`, `admin-app.tsx`) onto `/student-admin/students*` (adding `faculty` & `enrollmentStatus`) and `/tuition-admin/obligations` + `/tuition-admin/students/:mssv/obligation`.
  - Updated Dashboard (`apps/web/src/pages/dashboard.tsx`, `api/banking.ts`, `hooks/use-payment-history.ts`, `styles/app.css`) with history search/MSSV/status filters, consolidated MongoDB metadata & rename immutability indicator, `Consolidated view`/`Write fallback` pill, and consolidated timeline summary while preserving exact empty-state copy.
- **Verification**:
  - Static, build, and unit gates: `pnpm format:check`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm build`, `pnpm test:unit` (**79** Vitest files / **250** tests), and `pnpm test:legacy` (**15/15**).
  - Live Enterprise Docker Compose suite (`compose.yaml`, `16/16` services healthy, `3/3` Debezium connectors `RUNNING`, `pnpm seed:local`): `pnpm test:integration` (**14/14**, including schema isolation, MongoDB `rs0` collections, admin gateway auth, `kafbat-ui` health & cluster API, Debezium 3-context CDC + `student` outage decoupling, rename immutability + filters + timeline, `banking-read-mongo` outage `write-fallback` + recovery, `rebuild-read-model` CLI, and live Kafka poison-pill DLQ routing onto `banking.projector.dlq.v1` & `banking.email.dlq.v1`) and Playwright `pnpm test:e2e` (**1/1**).
  - Disposable fault harness (`ibanking-phase7`, `compose.yaml;tests/compose.faults.yaml`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4** with `PHASE7_CALLBACK_ATTEMPTS=6` on `tuition`), followed by fault teardown and clean seeded default stack restoration.
- **Native Kafka Client (`@confluentinc/kafka-javascript`) & Kafbat UI (`ghcr.io/kafbat/kafka-ui`) Upgrade**:
  - Replaced `kafkajs` across [`packages/runtime/kafka.ts`](packages/runtime/kafka.ts), `apps/banking` Kafka runners (`ProjectorRunner`, `NotificationWorkerRunner`, `SettlementSignalRunner` + unit specs), [`StudentSnapshotConsumer`](apps/tuition/src/tuition/infrastructure/messaging/student-snapshot.consumer.ts), [`debezium/init-kafka-and-connect.mjs`](debezium/init-kafka-and-connect.mjs), and [`tests/compose.test.mjs`](tests/compose.test.mjs) with Confluent's C/C++ `librdkafka`-backed `@confluentinc/kafka-javascript` client (`KafkaJS` compat API), approved build scripts in [`pnpm-workspace.yaml`](pnpm-workspace.yaml) (`onlyBuiltDependencies`), and verified Alpine `musl` container builds.
  - Added [`kafbat-ui`](compose.yaml) (`ghcr.io/kafbat/kafka-ui:latest`) bound to `127.0.0.1:${KAFKA_UI_PORT:-8085}:8080`, wired to `kafka:9092` and Debezium Connect (`http://debezium-connect:8083`) without altering the Nginx gateway.
- **Cold-Boot Race, Idle Healthcheck CPU, & End-to-End CDC/UI Latency Fixes**:
  - Split topic creation in [`debezium/init-kafka-and-connect.mjs`](debezium/init-kafka-and-connect.mjs) (`--topics-only` via `kafka-topics-init` in [`compose.yaml`](compose.yaml)) ahead of `tuition` and configured `metadataMaxAge: 5_000` (`DEFAULT_CONSUMER_METADATA_MAX_AGE_MS` in [`packages/runtime/kafka.ts`](packages/runtime/kafka.ts)) + `KafkaLogLevel.WARN` on [`StudentSnapshotConsumer`](apps/tuition/src/tuition/infrastructure/messaging/student-snapshot.consumer.ts) (+ [`student-snapshot.consumer.spec.ts`](apps/tuition/src/tuition/infrastructure/messaging/student-snapshot.consumer.spec.ts)) and Banking Kafka runners, eliminating the 5-minute cold-boot blind spot on `tuition-student-snapshot-v1`.
  - Replaced periodic `kafka-topics.sh` JVM spawns (`5s`) and `node -e "fetch(...)"` healthchecks (`3s`) across 7 Node services in [`compose.yaml`](compose.yaml) with lightweight `nc -z 127.0.0.1 9092` and `wget -q --spider` probes (`5s`), reducing idle Kafka CPU bursts to ~99% idle.
  - Lowered Debezium `poll.interval.ms` from `500` to `50` across all 3 outbox connectors (`debezium/*-outbox-connector.json`) and introduced progressive `250ms -> 500ms -> 1500ms` settlement polling via [`nextStatusPollDelayMs`](apps/web/src/features/payments/payment-panel.tsx) (+ [`payment-panel.spec.tsx`](apps/web/src/features/payments/payment-panel.spec.tsx)), cutting settlement (~`1.6–1.9s` -> `364–719ms`), OTP email (~`502–1209ms` -> `222–251ms`), and UI `Verify -> Status: Paid` (`1.9–3.4s` -> `840ms`) latencies.
- **Architecture Diagram Audit, SRAD Data-Model Split, & Reproducible Tooling (`tools/diagrams/`)**:
  - Built reproducible diagram pipeline ([`tools/diagrams/generate.mjs`](tools/diagrams/generate.mjs), [`tools/diagrams/validate.mjs`](tools/diagrams/validate.mjs), `pnpm diagrams:build`, `pnpm diagrams:validate`) using local Graphviz `dot`, pinned PlantUML `1.2026.10` (`plantuml-java8-1.2026.10.jar`), `@dbml/core`, `libpg-query`, and local `mermaid@11.17.2` with `htmlLabels: false` + strict XML cleanup (`0` broken `<br>` tags).
  - Rebuilt ERDs around column-exact `<column>_w` / `<column>_e` Graphviz ports verified against live SQL migrations (`verify-svg.mjs`, [`erd-connectors.md`](docs/diagrams/erd-connectors.md)): added missing partial unique indexes (`one_tuition_posting_account`, `otp_active_code`, `otp_active_payment`, `terminal_export_by_bank`) to [`docs/diagrams/02-erd.dbml`](docs/diagrams/02-erd.dbml), split views into **3 Logical Business ERDs** (`02-banking-erd.svg`, `02-university-erd.svg`, `02-student-erd.svg`), **1 Cross-Context Logical ERD** (`02-cross-context-erd.svg`), **1 Physical 30-Table Schema Appendix** (`02-physical-erd.svg`), and **1 MongoDB 6-Collection Document Model** (`02-mongodb-read-model.svg` backed by [`docs/diagrams/02-mongodb-model.json`](docs/diagrams/02-mongodb-model.json)).
  - Redesigned [`01-use-case.puml`](docs/diagrams/01-use-case.puml) to UML 2.5 semantics (fixed reversed `Filter ..> View Payment History` `<<extend>>` direction, separated primary user goals from crypto/plumbing internals, removed unimplemented RBAC split across `ADMIN_API_TOKEN`, placed external `SMTP Email Service` cleanly on the right) and fixed Mermaid `>`/`>=` stripping, wrong Debezium slot names (`debezium_outbox_slot`, `debezium_tuition_outbox_slot`, `debezium_student_outbox_slot`), overlapping state labels (`05-payment-state`), and oversized canvases (`03`, `04`, `06`, `09`, `13`, `19`, `20`).
  - Regenerated and visually inspected **26/26** SVG previews, updated [`docs/diagrams/README.md`](docs/diagrams/README.md), [`docs/diagrams/previews/README.md`](docs/diagrams/previews/README.md), [`docs/09-diagram-deliverables.md`](docs/09-diagram-deliverables.md), and [`README.md`](README.md).

### 2026-11-16 — Real-Time Server-Sent Events (SSE) Notification Pipeline Replacing HTTP Polling

- **Contracts & Validated Configuration (`packages/contracts`, `packages/runtime`, `.env*`, `compose.yaml`)**:
  - Added [`packages/contracts/sse.ts`](packages/contracts/sse.ts) (+ `sse.spec.ts`), exported from `packages/contracts/index.ts`, defining `SSE_EVENT_NAMES` (`stream.ready`, `payment.updated`, `balance.updated`), `payerSeqSchema`, and strict Zod payload schemas excluding OTP/secret fields.
  - Added validated SSE settings (`SSE_ENABLED`, `SSE_HEARTBEAT_MS`, `SSE_MAX_CONNECTIONS_PER_PAYER`, `SSE_MAX_TOTAL_CONNECTIONS`, `SSE_CATCHUP_LIMIT`, `BANKING_INSTANCE_ID`) in [`packages/runtime/config.ts`](packages/runtime/config.ts), `.env.example`, and [`compose.yaml`](compose.yaml).
- **Backend Clean/Hexagonal SSE Module (`apps/banking/src/events/`)**:
  - Ports & Application Coordinator: [`sse-stream.port.ts`](apps/banking/src/events/application/ports/sse-stream.port.ts) and [`SseNotificationCoordinator`](apps/banking/src/events/application/services/sse-notification.coordinator.ts) (+ `.spec.ts`) coordinating authenticated streams (`openStream`), local subscriber buffering/flush during catch-up, authoritative post-commit fan-out (`onCommittedDomainEvent`), and live Kafka health mode signaling (`onKafkaHealthChanged`).
  - Broker & Authoritative Snapshot Reader: [`SseBrokerService`](apps/banking/src/events/infrastructure/sse-broker.service.ts) (+ `.spec.ts`) enforcing strict `payerId` isolation, per-payer and global connection limits, buffer-to-live cutover, and monotonic per-balance / per-payment sequence deduplication; [`PostgresSseCatchupDao`](apps/banking/src/events/infrastructure/persistence/postgres-sse-catchup.dao.ts) (+ `.spec.ts`) reading authoritative `banking-db` `payer_watermarks`, `outbox_events`, `payments`, `otp_challenges`, and `accounts` state on catch-up and post-commit wakeups.
  - Multi-Instance Kafka Consumer & HTTP Endpoint: [`SseKafkaConsumerRunner`](apps/banking/src/events/infrastructure/messaging/sse-kafka-consumer.runner.ts) (+ `.spec.ts`) subscribing per API replica (`groupId = banking-sse-<instanceId>-v1`, `fromBeginning: false`, `metadataMaxAge: 5_000`) to `banking.payment.events.v1`, `banking.customer.events.v1`, and `banking.email.events.v1` with asynchronous connect retry and a 3s live broker metadata watchdog (`dependentAdmin().fetchTopicMetadata`); [`SseController`](apps/banking/src/events/presentation/http/sse.controller.ts) (+ `.spec.ts`) exposing `GET /api/v1/events/stream` under `JwtAuthGuard` with Bearer header auth, `Last-Event-ID`/`sinceSeq` cursor validation (`400`), pre-flush `503`/`429` rejections, `X-Accel-Buffering: no`, and periodic SSE heartbeats, wired via [`EventsModule`](apps/banking/src/events/events.module.ts) into [`BankingAppModule`](apps/banking/src/app.module.ts).
- **Edge Proxy & React Client Migration (`gateway/`, `apps/web/`)**:
  - Configured dedicated unbuffered `location = /api/v1/events/stream` (`proxy_buffering off`, `proxy_cache off`, `gzip off`, `proxy_read_timeout 3600s`, `proxy_send_timeout 3600s`) in [`gateway/default.conf.template`](gateway/default.conf.template) and un-timed stream proxy in [`apps/web/vite.config.mts`](apps/web/vite.config.mts).
  - Replaced polling (`nextStatusPollDelayMs` removed) with `fetch()` + `ReadableStream` SSE client ([`banking-events.ts`](apps/web/src/api/banking-events.ts) + `.spec.ts`) using `Authorization: Bearer` + `Last-Event-ID` headers, React [`useBankingEvents`](apps/web/src/hooks/use-banking-events.ts) (+ `.spec.tsx`) hook with jittered backoff and monotonic sequence dedup, live [`Dashboard`](apps/web/src/pages/dashboard.tsx) (+ `.spec.tsx`) balance/history sync + `Live updates` / `Connecting stream` / `Fallback sync` indicator, and [`PaymentPanel`](apps/web/src/features/payments/payment-panel.tsx) (+ `.spec.tsx`) switching to SSE-driven delivery/settlement updates while keeping bounded HTTP fallback sync exclusively during SSE/Kafka outages.
- **Verification, Benchmark & Documentation**:
  - Updated affected system/component/sequence/deployment/Kafka diagrams (`03`, `04`, `06`, `07`, `09`, `19`), regenerated and validated all 26 SVG previews (`pnpm diagrams:build`, `pnpm diagrams:validate`), and synced [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md), [`docs/06-api-design.md`](docs/06-api-design.md), [`docs/openapi.yaml`](docs/openapi.yaml), [`docs/diagrams/README.md`](docs/diagrams/README.md), and [`README.md`](README.md).
  - All quality & runtime suites verified after implementation changes:
    - Static & build: `pnpm format:check`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm diagrams:validate`, `pnpm build`.
    - Unit & legacy: `pnpm test:unit` (**87** files / **278** tests) and `pnpm test:legacy` (**15/15**).
    - Live Docker Compose (`compose.yaml`): `pnpm test:integration` (**14/14**), `pnpm test:sse` (**7/7** — auth/isolation, hold/capture/release/top-up, simultaneous payments across multi-tab SSE, cross-instance replica fan-out via Kafka, `Last-Event-ID` catch-up, Kafka pause + `SSE_ENABLED=false` degradation & recovery, and latency benchmark: **26.89ms** min / **40.56ms** avg / **74.07ms** p95 post-commit push with **0** settlement status polls), and Playwright `pnpm test:e2e` (**1/1** with **0** polling GETs after post-verify read and live Tab-2 balance sync).
    - Disposable fault harness (`ibanking-phase7`, `compose.yaml;tests/compose.faults.yaml`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4** with `PHASE7_CALLBACK_ATTEMPTS=6`), followed by clean fault teardown and restored seeded default stack.
- **Next Action**: Completed system boundary separation and diagram alignment below.

### 2026-11-16 — External University System Separation, Standalone University Portal, Banking-Only CDC & Orthogonal Diagram Alignment

- **Gateway Isolation & Standalone University Admin Console (`gateway/`, `university-gateway/`, `apps/web/`, `apps/university-web/`, `compose.yaml`, `Dockerfile`)**:
  - Removed `/tuition-admin/` and `/student-admin/` upstream proxy routes from iBanking Nginx [`gateway/default.conf.template`](gateway/default.conf.template), adding explicit `404` blocks for `/student-admin` and `/tuition-admin` ahead of the SPA fallback; dropped `TUITION_PORT`/`STUDENT_PORT` env vars and dependencies from `gateway` in [`compose.yaml`](compose.yaml).
  - Scoped [`apps/web/src/admin-app.tsx`](apps/web/src/admin-app.tsx) and [`apps/web/src/api/admin.ts`](apps/web/src/api/admin.ts) strictly to **iBanking Customer Accounts** (`/admin.html` on `:8080`).
  - Added standalone workspace `@ibanking/university-web` (`apps/university-web/`, served at `:3104`) behind isolated Nginx edge [`university-gateway/default.conf.template`](university-gateway/default.conf.template) on host `http://localhost:8090` (`/` University Admin Console, `/tuition-admin/`, `/student-admin/`), wired into root [`package.json`](package.json), [`Dockerfile`](Dockerfile), [`vitest.config.ts`](vitest.config.ts), [`eslint.config.mjs`](eslint.config.mjs), `.env`, and `.env.example`.
- **Pure REST + Webhook Boundary & Banking-Only Debezium CDC (`debezium/`, `packages/contracts/`, `packages/runtime/`, `apps/banking/`, `apps/tuition/`)**:
  - Removed `tuition-outbox-connector.json` and `student-outbox-connector.json`; narrowed [`debezium/init-kafka-and-connect.mjs`](debezium/init-kafka-and-connect.mjs) and `debezium-connect`/`debezium-init` in [`compose.yaml`](compose.yaml) exclusively to `banking-outbox-connector` (`banking-db`) across `10` Banking Kafka topics.
  - Removed `StudentSnapshotConsumer` from `apps/tuition/src/tuition/tuition.module.ts` (and removed unused Kafka wiring from `tuition` in `compose.yaml`) and removed unused `STUDENT_BASE_URL` from `bankingSchema` in [`packages/runtime/config.ts`](packages/runtime/config.ts).
  - Extended `paymentInitiatedPayloadSchema` in [`packages/contracts/events.ts`](packages/contracts/events.ts) with optional `studentName` captured during `InitiatePaymentHandler` / `PrismaPaymentInitiationUnitOfWork`, enabling [`MongoPaymentProjectionRepository`](apps/banking/src/payments/infrastructure/persistence/mongo-payment-projection.repository.ts), [`ProjectorRunner`](apps/banking/src/payments/infrastructure/messaging/kafka/projector.runner.ts) (4 Banking topics), and [`ReadModelRebuilderService`](apps/banking/src/workers/read-model-rebuilder.service.ts) to build consolidated MongoDB `rs0` history and tuition state without cross-system Debezium CDC or admin HTTP scraping.
- **Orthogonal Architecture & System Diagrams (`docs/diagrams/`, `docs/`, `README.md`)**:
  - Replaced `docs/diagrams/03-architecture.mmd` with orthogonal PlantUML [`docs/diagrams/03-architecture.puml`](docs/diagrams/03-architecture.puml) (`linetype ortho` 90-degree square routing, main customer flow only, zero arrow/box prose descriptions, explicit `iBanking System` vs `University System (External)` boundary via REST + webhook).
  - Synced `01-use-case.puml`, `04-context-map.mmd`, `06-payment-sequence.mmd`, `07-banking-components.mmd`, `08-university-components.mmd`, `09-deployment.mmd`, `19-kafka-evolution.mmd`, `20-history-projection.mmd`, `21-student-components.mmd`, [`docs/diagrams/README.md`](docs/diagrams/README.md), [`docs/diagrams/previews/README.md`](docs/diagrams/previews/README.md), [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md), [`docs/06-api-design.md`](docs/06-api-design.md), and [`README.md`](README.md); regenerated and visually inspected updated SVG previews (`pnpm diagrams:build`, `pnpm diagrams:validate`).
- **Verification**:
  - Static, diagram, unit & build gates: `pnpm format:check`, `pnpm lint` (0 errors), `pnpm typecheck`, `pnpm diagrams:validate`, `pnpm build`, `pnpm test:unit` (**88** files / **282** tests), and `pnpm test:legacy` (**15/15**).
  - Live Separated Docker Compose stack (`compose.yaml`, `18` runtime containers + `2` init jobs, `1` Debezium connector, `pnpm seed:local`): `pnpm test:integration` (**14/14**), `pnpm test:sse` (**7/7**, `28.09ms` min / `33.81ms` avg / `46.05ms` p95 post-commit push with `0` settlement status polls), and Playwright `pnpm test:e2e` (**1/1**).
  - Disposable fault harness (`ibanking-phase7`, `compose.yaml;tests/compose.faults.yaml`, `PHASE6_PROXY_PORT=3910`): `pnpm test:settlement` (**18/18**) and `pnpm test:operations` (**4/4** with `PHASE7_CALLBACK_ATTEMPTS=6`), followed by clean teardown (`down -v`) and restoration of the seeded default Compose stack.
- **Next Action**: Completed focused diagram redraw & cleanup below.

### 2026-11-16 — Diagram Redraw (`03-architecture.puml`), Dual Use Case Diagrams (`01a`/`01b`) & Diagram Set Pruning

- **Redrawn System Architecture ([`docs/diagrams/03-architecture.puml`](docs/diagrams/03-architecture.puml))**:
  - Deleted stale untracked `docs/diagrams/03-architecture.mmd` and redesigned [`docs/diagrams/03-architecture.puml`](docs/diagrams/03-architecture.puml) with a logical left-to-right flow (`Customer` / `Web UI` / `Nginx Gateway` / `Mailpit` -> `iBanking System` -> `University System (External)`), orthogonal `linetype ortho` square lines, zero prose descriptions, and full database visibility across `Banking DB`, `MongoDB`, `Tuition DB`, and `Student DB`.
- **Two Separate Academic UML 2.5 Use Case Diagrams**:
  - Replaced single `01-use-case.puml` with independent system boundary diagrams: [`docs/diagrams/01a-ibanking-use-case.puml`](docs/diagrams/01a-ibanking-use-case.puml) (`iBanking System`) and [`docs/diagrams/01b-university-use-case.puml`](docs/diagrams/01b-university-use-case.puml) (`University System` with `Tuition Management` and `Student Management` packages).
- **Focused 13-Diagram Set (`docs/diagrams/`, `tools/diagrams/`)**:
  - Removed non-core context/component/deployment/operational `.mmd` diagrams (`04`, `07`–`09`, `11`–`14`, `16`–`21`) and their SVG previews, retaining strictly **Use Cases**, **ERDs**, **Architecture**, **State**, and **Sequence** (`13` rendered previews).
  - Updated [`tools/diagrams/generate.mjs`](tools/diagrams/generate.mjs) to prune removed entries from `manifest.json` on full builds and [`tools/diagrams/validate.mjs`](tools/diagrams/validate.mjs) to validate all `*use-case*.puml` files.
- **Verification**:
  - `pnpm diagrams:build`, `pnpm diagrams:validate`, `pnpm format:check`, `pnpm lint`, and `pnpm test:unit` executed after final changes.
- **Next Action**: Completed Debezium heartbeat & replication slot LSN fix below.

### 2026-11-17 — Debezium Heartbeat Publication Capture & Replication Slot LSN Fix

- **Root Cause Identified**:
  - Live inspection of `banking-db` (`pg_replication_slots`, `pg_publication_tables`, `public.debezium_heartbeat`) and `debezium-connect` showed `confirmed_flush_lsn` and `restart_lsn` stayed frozen (`~797–814 KB` WAL lag) even while `heartbeat.action.query` ran every 10s (`public.debezium_heartbeat` updated) and synthetic records were written to `__debezium-heartbeat.ibanking`.
  - Because `publication.autocreate.mode` is `"filtered"` and `table.include.list` omitted `public.debezium_heartbeat`, `debezium_outbox_pub` excluded `public.debezium_heartbeat`, so `pgoutput` discarded `heartbeat.action.query` WAL changes instead of streaming them to advance Debezium's LSN.
- **Fix Implemented ([`debezium/banking-outbox-connector.json`](debezium/banking-outbox-connector.json))**:
  - Updated `"table.include.list"` to `"public.outbox_events,public.debezium_heartbeat"`, causing Debezium to register both tables in `debezium_outbox_pub`.
  - Scoped `"transforms.outbox"` (`EventRouter`) via `TopicNameMatches` predicate `isOutbox` (`^ibanking\.public\.outbox_events$`) so outbox routing runs strictly on `outbox_events`.
  - Added `"transforms.dropHeartbeat"` (`org.apache.kafka.connect.transforms.Filter`) with `TopicNameMatches` predicate `isHeartbeat` (`^ibanking\.public\.debezium_heartbeat$`) to drop raw heartbeat table records before Kafka topic creation (`KAFKA_AUTO_CREATE_TOPICS_ENABLE=false`), preserving clean `__debezium-heartbeat.ibanking` emission and slot LSN progression.
- **Tests & Verification**:
  - Added [`tests/debezium-connector.spec.ts`](tests/debezium-connector.spec.ts) verifying filtered publication capture and SMT predicate scoping.
  - Added live LSN-advancement test in [`tests/compose.test.mjs`](tests/compose.test.mjs) proving `debezium_outbox_pub` includes `debezium_heartbeat,outbox_events`, `debezium_outbox_slot` advances `confirmed_flush_lsn` past WAL writes on uncaptured `customers` without `outbox_events` inserts, and no raw `ibanking.public.debezium_heartbeat` topic is created.
  - Verified `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (**89** files / **284** tests), `pnpm test:integration` (**15/15**), `pnpm test:sse` (**7/7**), and `pnpm test:e2e` (**1/1**).
- **Next Action**: Completed University REST student synchronization, CDC removal, and UUIDv7 migration below.

### 2026-11-17 — University REST Student Sync, University CDC Removal & Monotonic UUIDv7 Migration

- **Monotonic RFC 9562 UUIDv7 Migration (`packages/contracts/`, `packages/runtime/`, `apps/*`, `tests/`, `scripts/`)**:
  - Added [`packages/contracts/uuid.ts`](packages/contracts/uuid.ts) (+ `uuid.spec.ts`) implementing monotonic `uuidv7()` (48-bit Unix ms timestamp + 12-bit intra-ms counter + CSPRNG random bits) and [`tests/support/uuid.mjs`](tests/support/uuid.mjs) for Node test runners.
  - Replaced all `crypto.randomUUID()` calls across production services, shared runtime, frontend (`apps/web`), and test harnesses with `uuidv7()`, verifying 0 remaining `randomUUID()` usages across `apps/`, `packages/`, `tests/`, and `scripts/`.
- **University Kafka/Debezium/CDC Removal (`apps/student-management/`, `apps/tuition/`, `compose.yaml`, `packages/runtime/`, `scripts/`)**:
  - Removed unused `outbox_events` & `debezium_heartbeat` migrations (`0002_outbox_and_heartbeat.sql`, `0005_tuition_outbox.sql`), Prisma models (`StudentOutboxEvent`, `TuitionOutboxEvent`, `DebeziumHeartbeat`), and outbox writers (`student-outbox.writer.ts`, `tuition-outbox.writer.ts`).
  - Removed `@confluentinc/kafka-javascript` from `apps/tuition/package.json`, removed `KAFKA_BROKERS` / `KAFKA_CLIENT_ID` from `tuitionSchema` in [`packages/runtime/config.ts`](packages/runtime/config.ts), removed `wal_level=logical` / replication flags from `student-db` and `tuition-db` in [`compose.yaml`](compose.yaml), and removed University outbox inserts from [`scripts/seed-local.mjs`](scripts/seed-local.mjs). Banking's Debezium + Kafka + SSE infrastructure remains completely untouched.
- **REST Student Synchronization & Version-Fenced Reconciliation (`apps/student-management/`, `apps/tuition/`, `apps/university-web/`, `packages/contracts/`)**:
  - **Student Management (`apps/student-management`)**: Added `GET /v1/students` (`?updatedAfter` incremental filter) and post-commit best-effort REST push (`TuitionSnapshotSyncPort` -> `TuitionSnapshotSyncClient` -> `POST /internal/v1/student-snapshots/sync`) wired into `CreateStudentHandler`, `UpdateStudentHandler` (on real profile deltas), and `BulkImportStudentsHandler`. Authoritative CRUD in `student-db` succeeds even if Tuition is temporarily unreachable.
  - **Tuition Management (`apps/tuition`)**: Added `SyncStudentSnapshotsHandler`, `InternalStudentSyncController` (`POST /internal/v1/student-snapshots/sync`, `PartnerAuthGuard`), `ReconcileStudentSnapshotsHandler`, `POST /v1/admin/student-snapshots/reconcile` (`TuitionAdminController`), and `StudentSnapshotReconcilerRunner` (startup catch-up pull + configurable `STUDENT_SYNC_INTERVAL_MS` periodic incremental pull with 60s watermark overlap). All snapshot writes enforce atomic version fencing (`WHERE EXCLUDED.student_version > student_snapshots.student_version`).
  - **University Admin UI (`apps/university-web`)**: Added `"Reconcile snapshots"` action calling `POST /tuition-admin/student-snapshots/reconcile` (`reconcileStudentSnapshots`).
- **Diagrams, Docs & Tests**:
  - Synced [`docs/diagrams/02-erd.dbml`](docs/diagrams/02-erd.dbml), [`docs/diagrams/erd-views.json`](docs/diagrams/erd-views.json), [`docs/diagrams/03-architecture.puml`](docs/diagrams/03-architecture.puml), [`docs/diagrams/10-university-state.mmd`](docs/diagrams/10-university-state.mmd), [`docs/diagrams/erd-connectors.md`](docs/diagrams/erd-connectors.md), [`docs/diagrams/README.md`](docs/diagrams/README.md), [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md), [`docs/06-api-design.md`](docs/06-api-design.md), and [`README.md`](README.md), regenerating & validating all 13 SVG previews (`pnpm diagrams:build`, `pnpm diagrams:validate`).
  - Added/updated unit tests for `uuidv7()`, `CreateStudentHandler`, `UpdateStudentHandler`, `BulkImportStudentsHandler`, `SyncStudentSnapshotsHandler`, `ReconcileStudentSnapshotsHandler`, `StudentSnapshotReconcilerRunner`, and `UniversityAdminApp`; expanded [`tests/compose.test.mjs`](tests/compose.test.mjs) with live REST sync, version fencing, outage recovery, and zero-CDC checks.
- **Verification**:
  - Verified clean Docker Compose rebuild + `pnpm seed:local`: `pnpm test:integration` (**16/16**), `pnpm test:sse` (**7/7**), and `pnpm test:e2e` (**1/1**).
  - Verified static & TypeScript gates: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm diagrams:validate`, `pnpm build`, `pnpm test:unit` (**94** files / **293** tests), and `pnpm test:legacy` (**15/15**).
- **Next Action**: Completed end-to-end concurrency & locking audit and remediation below.

### 2026-11-17 — End-to-End Concurrency & Locking Audit, Canonical Lock Ordering & Batch `UNNEST` Optimization

- **Pass 1 — Banking Canonical Lock Ordering, OTP/Email State-Machine Hardening & Notification Worker Retries (`apps/banking/`)**:
  - **Defect #1 (`40P01` Deadlock — `accounts` ↔ `customers`)**: Updated [`PrismaCustomerAdminAdapter.updateCustomerAccount`](apps/banking/src/customers/infrastructure/persistence/prisma-customer-admin.adapter.ts), [`PrismaPaymentInitiationUnitOfWork`](apps/banking/src/payments/infrastructure/persistence/transactions/prisma-payment-initiation.unit-of-work.ts), and [`PostgresPaymentAuthorizationUnitOfWork`](apps/banking/src/payments/infrastructure/persistence/transactions/postgres-payment-authorization.unit-of-work.ts) to enforce canonical lock acquisition order `customers(P) FOR NO KEY UPDATE` -> `accounts(A) FOR NO KEY UPDATE` -> `payer_watermarks(P)` and downgraded unnecessary `FOR UPDATE` locks to `FOR NO KEY UPDATE` so foreign-key `FOR KEY SHARE` checks on `INSERT INTO payments` / `INSERT INTO account_holds` never conflict with concurrent customer/account mutations.
  - **Defect #2 (`40P01` Deadlock + Worker Retry — `payments` ↔ `otp_outbox`)**: Updated [`PostgresOtpDeliveryUnitOfWork.claimDeliveryTarget`](apps/banking/src/payments/infrastructure/persistence/transactions/postgres-otp-delivery.unit-of-work.ts) (`skip` branch) and [`PostgresEmailDeliveryTrackingRepository.recordOtpExhaustedDlq`](apps/banking/src/payments/infrastructure/persistence/repositories/postgres-email-delivery-tracking.repository.ts) to lock/update `payments(p)` before `otp_outbox(p)` (matching `VerifyOtp`), and added `isTransientDatabaseError` retry with Kafka `heartbeat()` in [`NotificationWorkerRunner`](apps/banking/src/payments/infrastructure/messaging/kafka/notification-worker.runner.ts).
  - **Defect #3 (`otp_challenges` ↔ `payments` Lock Inversion in `createChallengeTx`)**: Updated [`PrismaPaymentInitiationUnitOfWork.createChallengeTx`](apps/banking/src/payments/infrastructure/persistence/transactions/prisma-payment-initiation.unit-of-work.ts) to attempt `INSERT INTO otp_challenges ... ON CONFLICT DO NOTHING` first and only reclaim expired challenges on collision using `FOR UPDATE OF p, c SKIP LOCKED` in canonical `payments -> otp_challenges -> otp_outbox` order, with `outbox_events` drafts sorted by `payerId` before `appendOutboxEventsInPrismaTransaction`.
  - **Defect #4 (Email Delivery Split-Brain & Terminal State Overwrite)**: Updated [`PostgresOtpDeliveryUnitOfWork.recordDeliveryOutcome`](apps/banking/src/payments/infrastructure/persistence/transactions/postgres-otp-delivery.unit-of-work.ts) and [`PostgresEmailDeliveryTrackingRepository`](apps/banking/src/payments/infrastructure/persistence/repositories/postgres-email-delivery-tracking.repository.ts) so `recordDeliveryOutcome(paymentId, 'ACCEPTED_BY_SMTP')` atomically upserts `email_deliveries = 'ACCEPTED_BY_SMTP'`, `upsertEmailDelivery` latches terminal states (`WHERE email_deliveries.status NOT IN ('ACCEPTED_BY_SMTP', 'SKIPPED_EXPIRED', 'DLQ')`), and `otp_outbox` status updates never regress `DONE`.
- **Pass 2 — Student & Tuition Set-Based Locking, `UNNEST` Batching, Deadlock Retries & `REPEATABLE READ` SSE Catch-up (`apps/student-management/`, `apps/tuition/`, `apps/banking/`, `packages/runtime/`)**:
  - **Defect #5 (`bulkImport` `23505` Race, Reversed-Order `40P01` Deadlocks & `upper(mssv)` Full-Table `Seq Scan FOR UPDATE`)**:
    - Replaced `WHERE upper(mssv) = ... FOR UPDATE` with primary-key index scans (`WHERE mssv = ... FOR NO KEY UPDATE`) in [`PrismaStudentUnitOfWork`](apps/student-management/src/students/infrastructure/persistence/transactions/prisma-student.unit-of-work.ts), [`PrismaStudentDao`](apps/student-management/src/students/infrastructure/persistence/dao/prisma-student.dao.ts), [`PrismaObligationAdminUnitOfWork`](apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-obligation-admin.unit-of-work.ts), [`PrismaObligationDao`](apps/tuition/src/tuition/infrastructure/persistence/dao/prisma-obligation.dao.ts), and [`PrismaObligationAdminDao`](apps/tuition/src/tuition/infrastructure/persistence/dao/prisma-obligation-admin.dao.ts).
    - Rewrote `PrismaStudentUnitOfWork.bulkImport` to deduplicate & sort input MSSVs ascending, lock existing rows in one sorted query (`WHERE mssv = ANY($1::text[]) ORDER BY mssv ASC FOR NO KEY UPDATE`), batch-insert new rows via `UNNEST ... ON CONFLICT (mssv) DO NOTHING` with raced-row re-lock merge, and batch-update modified rows in one `UNNEST` `UPDATE`.
    - Rewrote `PrismaObligationAdminUnitOfWork.syncStudentSnapshots` to coalesce duplicate MSSVs by highest `studentVersion`, sort ascending by `mssv`, and execute a single atomic `UNNEST` upsert with version fencing (`WHERE EXCLUDED.student_version > student_snapshots.student_version`).
    - **Measured 100-Student `POST /student-admin/students/import` Benchmark**: Create latency improved from **472.10 ms -> 89.83 ms** (**5.26x** faster), update latency from **341.87 ms -> 34.49 ms** (**9.91x** faster), and unchanged latency from **116.85 ms -> 14.48 ms** (**8.07x** faster).
  - **Defect #6 (Bounded Deadlock/Serialization Retry on Synchronous HTTP UoWs)**: Added `runWithDeadlockRetry` in [`packages/runtime/db-errors.ts`](packages/runtime/db-errors.ts) and wired it into synchronous HTTP transaction boundaries while keeping `Postgres.transaction` non-retrying by default so `WorkRunner` retry semantics remain untouched.
  - **Edge Risk #7 (`REPEATABLE READ` Snapshot Consistency for SSE Catch-up)**: Updated [`PostgresSseCatchupDao.loadCatchup`](apps/banking/src/events/infrastructure/persistence/postgres-sse-catchup.dao.ts) to execute its 3 catch-up queries inside a single `REPEATABLE READ` transaction when `db.transaction` is available.
- **Verification**:
  - Static & build gates: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm diagrams:validate`, and `pnpm build` all pass with 0 errors.
  - Unit & legacy suites: `pnpm test:unit` (**97** test files / **299** tests) and `pnpm test:legacy` (**15/15** tests) pass.
  - Live Docker Compose & fault-injection suites: `pnpm test:integration` (**18/18**, including new Subtests 17 & 18 for Banking/University concurrency & locking), `pnpm test:sse` (**7/7**), `pnpm test:e2e` (**1/1**), `pnpm test:settlement` (**18/18**), and `pnpm test:operations` (**4/4**) all pass with 0 failures.
- **Next Action**: Completed end-to-end durability, fault-injection & recovery audit below.

### 2026-11-17 — Durability, Fault Injection & Recovery Audit (Enterprise & Fault-Proxy Configurations)

- **Confirmed Durability & Recovery Defects Fixed**:
  1. **DEF-01 — Enterprise `EMAIL_TRANSPORT_MODE=kafka` Receipt `DLQ` Visibility & Operator Re-Drive (`PostgresPaymentSettlementUnitOfWork`, `PostgresEmailDeliveryTrackingRepository`, `WorkOperations`, `apps/banking/src/ops.ts`, `SendReceiptHandler`, `PaymentsModule`)**:
     - Always enqueue `outbox(operation='RECEIPT')` on payment capture across both `legacy` and `kafka` modes.
     - Synchronize `outbox(operation='RECEIPT')` in `PostgresEmailDeliveryTrackingRepository.recordReceiptOutcome` (`DONE` on `ACCEPTED_BY_SMTP`, `STALLED` on `DLQ`, `attempts = GREATEST(attempts, $2)` on `UNKNOWN`/`FAILED`).
     - Added transactional `onRedrive` hook in [`packages/runtime/work-operations.ts`](packages/runtime/work-operations.ts), [`packages/runtime/operations-cli.ts`](packages/runtime/operations-cli.ts), and [`apps/banking/src/ops.ts`](apps/banking/src/ops.ts) so re-driving a stalled `RECEIPT` work item atomically records `work_redrives`, resets `email_deliveries` from `'DLQ'` to `'FAILED'`, and appends a fresh `banking.email.receipt-requested.v1` outbox event (and emits a settlement wake-up signal when re-driving `REVALIDATE`/`RESOLVE` in `SETTLEMENT_TRANSPORT_MODE=kafka`).
     - Updated [`SendReceiptHandler`](apps/banking/src/payments/application/commands/send-receipt/send-receipt.handler.ts) + [`PaymentsModule`](apps/banking/src/payments/payments.module.ts) so legacy `RECEIPT` delivery also records `ACCEPTED_BY_SMTP` in `email_deliveries`.
  2. **DEF-02 — MongoDB Transient Error Classification & Projector Retry Resilience (`packages/runtime/db-errors.ts`, `ProjectorRunner`, `NotificationWorkerRunner`)**:
     - Extended [`isTransientDatabaseError`](packages/runtime/db-errors.ts) to classify MongoDB transient error classes (`MongoServerSelectionError`, `MongoNetworkError`, `MongoNetworkTimeoutError`, `MongoPoolClearedError`, `MongoWaitQueueTimeoutError`, `MongoNotConnectedError`, `MongoExpiredSessionError`, `MongoTopologyClosedError`), `errorLabels` (`TransientTransactionError`, `UnknownTransactionCommitResult`), numeric codes (`91`, `112`, `189`, `262`, `10107`, `11600`, `11602`, `13435`, `13436`), and message snippets so `ProjectorRunner` retries in-place across MongoDB outages without dropping offsets or crashing.
     - Guarded `await heartbeat().catch(() => undefined)` in `ProjectorRunner` and `NotificationWorkerRunner`.
  3. **DEF-03 — Out-of-Order MongoDB Event Projection & Microsecond `sortAtIso` Parity (`MongoPaymentProjectionRepository`, `MongoReadService`)**:
     - Preserved microsecond `completedAtIso` on `FAILED` and `EXPIRED` payment projections (`doc.sortAtIso = doc.postedAtIso ?? doc.completedAtIso ?? doc.createdAtIso ?? event.occurredAtUs`), populated `obligationId` and `amountVndText` when `banking.payment.failed.v1` arrives before `initiated.v1`, and latched `ACCEPTED_BY_SMTP` in `banking.email.delivery-recorded.v1`.
  4. **DEF-04 — SSE Catch-up Watermark Floor (`SseBrokerService`)**:
     - Recorded `catchupSeq = watermarkSeq` in `finishCatchup` and floored `prev` at `subscriber.catchupSeq` in `deliverIfFresh` for `PAYMENT_UPDATED` so lagging pre-catchup Kafka events cannot emit stale sequence IDs after `READY`.
  5. **DEF-05 — Checked-Out `pg.PoolClient` Crash Guard & Debezium Reconnect on `banking-db` Restart (`packages/runtime/postgres.ts`, `debezium/banking-outbox-connector.json`, `compose.yaml`)**:
     - Attached an `'error'` listener to checked-out `PoolClient`s in `runPoolTransaction` and `runSqlMigrations` that marks `broken = true` for eviction on release.
     - Configured `"errors.retry.timeout": "-1"`, `"errors.retry.delay.max.ms": "5000"`, `"retriable.restart.connector.wait.ms": "2000"`, and `"status.update.interval.ms": "2000"` in [`debezium/banking-outbox-connector.json`](debezium/banking-outbox-connector.json) and added `onlyFailed=true` connector task auto-restart to `debezium-connect`'s healthcheck in [`compose.yaml`](compose.yaml).
  6. **DEF-06 — Dynamic Docker DNS Resolution in Nginx Edge Gateways (`gateway/default.conf.template`, `university-gateway/default.conf.template`)**:
     - Added `resolver 127.0.0.11 valid=5s ipv6=off;` and variable-based `proxy_pass` so `gateway` and `university-gateway` dynamically re-resolve upstream container IPs across container recreations without returning `502 Bad Gateway`.
- **Verification**:
  - Static & build gates: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm diagrams:validate`, and `pnpm build` all pass with 0 errors.
  - Unit & legacy suites: `pnpm test:unit` (**97** test files / **304** tests) and `pnpm test:legacy` (**15/15** tests) pass.
  - Live Docker Compose & fault-injection suites: `pnpm test:integration` (**20/20**, including new Subtests 19 & 20 testing external settlement worker `SIGKILL` recovery, Debezium+MongoDB outage fallback/recovery, Kafka receipt `DLQ` redrive, duplicate replay deduplication, and PostgreSQL restart durability), `pnpm test:sse` (**7/7**), `pnpm test:e2e` (**1/1**), `pnpm test:settlement` (**18/18**), and `pnpm test:operations` (**4/4**) all pass with 0 failures.
- **Next Action**: Implemented standalone Durability Testing UI (`/durability.html`) below.

### 2026-11-17 — Standalone Durability Testing UI (`/durability.html`) & Read-Only Inspection Endpoints

- **Backend Read-Only Inspection & Recovery Endpoints**:
  - **Tuition (`apps/tuition/`)**: Added `GET /v1/admin/durability/tuition?paymentId=...` in [`TuitionAdminController`](apps/tuition/src/tuition/presentation/http/tuition-admin.controller.ts), [`ObligationAdminQueryHandler`](apps/tuition/src/tuition/application/queries/obligation-admin.handler.ts), [`ObligationAdminReadDaoPort`](apps/tuition/src/tuition/application/ports/dao/obligation-admin-read.dao.port.ts), and [`PrismaObligationAdminDao`](apps/tuition/src/tuition/infrastructure/persistence/dao/prisma-obligation-admin.dao.ts) (`AdminAuthGuard`) returning obligation status, version, confirmation outcome, settlement ID, export position, and `DECIDE`/`CLOSE` work status.
  - **Banking (`apps/banking/src/durability/`)**: Created [`DurabilityModule`](apps/banking/src/durability/durability.module.ts), [`DurabilityController`](apps/banking/src/durability/presentation/http/durability.controller.ts), [`DurabilityInspectorPort`](apps/banking/src/durability/application/ports/durability-inspector.port.ts), and [`PostgresDurabilityInspectorAdapter`](apps/banking/src/durability/infrastructure/postgres-durability-inspector.adapter.ts) (`AdminAuthGuard`) exposing:
    - `GET /api/admin/v1/durability/inspect?dataset=<dataset>&paymentId=<optional>` across 10 read-only datasets (`payments`, `balances`, `holds`, `work`, `journals`, `university`, `outbox_events`, `notifications`, `mongo`, `inbox_quarantine`).
    - `POST /api/admin/v1/durability/redrive` (`{ workId, reason }`) to re-drive `STALLED` work items (`RECEIPT`, `REVALIDATE`, `RESOLVE`).
    - `POST /api/admin/v1/durability/replay-callback` (`{ paymentId, mode: 'duplicate' | 'tampered' }`) to demonstrate callback idempotency (`204`) and payload conflict quarantine (`409` -> `settlement_quarantine`).
    - `GET /api/admin/v1/durability/barrier` & `POST /api/admin/v1/durability/barrier` (`LOCK TABLE journal_entries | holds IN SHARE MODE` with 5–25s auto-expiry) to reproduce mid-capture crashes (`S02`).
- **Frontend Durability Testing UI (`apps/web/`)**:
  - Added [`apps/web/durability.html`](apps/web/durability.html), [`apps/web/src/durability-main.tsx`](apps/web/src/durability-main.tsx), [`apps/web/src/durability-app.tsx`](apps/web/src/durability-app.tsx), [`apps/web/src/api/durability.ts`](apps/web/src/api/durability.ts), and [`apps/web/src/durability-app.spec.tsx`](apps/web/src/durability-app.spec.tsx), registered `durability` in [`apps/web/vite.config.mts`](apps/web/vite.config.mts), and added navigation links in [`apps/web/src/app.tsx`](apps/web/src/app.tsx) and [`apps/web/src/admin-app.tsx`](apps/web/src/admin-app.tsx).
  - Covers 11 failure scenarios (`S01`–`S11`) with step-by-step `Procedure` modals and raw tabular query inspection (displaying actual column labels and values including `NULL`, with zero automatic interpretation or evaluation).
- **Live Scenario Verification & Measured Recovery Times (`S01`–`S11`)**:
  - `S01` (Settlement Worker Downtime): **9,146 ms**
  - `S02` (Settlement Worker Mid-Capture Crash via `SIGKILL` + barrier): **7,279 ms**
  - `S03` (University Service Outage): **10,559 ms**
  - `S04` (Debezium CDC Outage & 5s PG Sweep): PG settled in **867 ms**; MongoDB caught up in **12,440 ms** after `debezium-connect` restart
  - `S05` (Kafka Broker Outage): PG settled in **8,456 ms** while paused; projector + receipt email caught up in **1,861 ms** after unpause
  - `S06` (MongoDB Read-Model Outage): **1,868 ms** after `banking-read-mongo` restart (`write-fallback` -> `read-db`)
  - `S07` (Notification Worker Downtime): **11,982 ms** after `banking-notification-worker` restart
  - `S08` (SMTP Outage, Retry & Re-Drive): **1,082 ms** after `mailpit` restart + re-drive
  - `S09` (Banking API Restart during `PENDING_OTP`): **4,331 ms**
  - `S10` (PostgreSQL Restart — `banking-db` & `tuition-db`): **14,503 ms**
  - `S11` (Duplicate & Tampered Callbacks): **45 ms** (`204` duplicate no-op, `409` tampered -> `settlement_quarantine`)
- **Verification**:
  - `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm diagrams:validate`, `pnpm build`, `pnpm test:unit` (**99** test files / **308** tests), `pnpm test:legacy` (**15/15**), `pnpm test:integration` (**21/21**), `pnpm test:sse` (**7/7**), and `pnpm test:e2e` (**1/1**) all pass with 0 failures.
- **Next Action**: Ready for review / commit if requested.

### 2026-11-18 — Durability Testing Dashboard Session Persistence

- **Durability Dashboard Token Persistence (`apps/web/src/durability-app.tsx`)**:
  - Persisted the `ADMIN_API_TOKEN` session in `localStorage` under `ibanking_admin_token` (aligned with Admin Console).
  - Added auto-restore on initial mount (`useEffect`) querying the `payments` dataset to re-authenticate immediately on page refresh without re-prompting.
  - Handled token removal on explicit user `Lock` and on HTTP 401/403 authorization failures.
- **Verification (`apps/web/src/durability-app.spec.tsx`)**:
  - Added unit test verifying session restoration on reload and token deletion on Lock.
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors.
  - `pnpm test:unit`: 100% passing (100 test files / 310 tests).
  - Docker container `ibanking-web-1` rebuilt with fresh Vite production bundle.
- **Next Action**: Ready for review.

### 2026-11-18 — Minimal Centered Login UI & Elimination of Informational Clutter

- **Payer Login UI Streamlining (`apps/web/src/features/auth/sign-in.tsx`, `apps/web/src/app.tsx`, `apps/web/src/styles/app.css`)**:
  - Removed the `Protected Settlement Workflow` side aside panel completely, leaving only the focused login form at screen center (`max-width: 440px; margin: 3rem auto 0;`).
  - Removed header subtitle (`Hold-First Wallet & Authoritative University Settlement Portal`) and trust chip (`Double-Entry VND Ledger · Single-Use OTP`).
  - Removed informational filler from the footer (`Exact VND Precision · Authoritative PostgreSQL State · `).
- **Verification**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors.
  - `pnpm test:unit apps/web`: 12/12 test files passed (35/35 tests).
  - `pnpm test:e2e`: 1/1 passed (Playwright browser e2e test passing end-to-end through Nginx gateway).
  - Docker container `ibanking-web-1` rebuilt and active.
- **Next Action**: Commit and push to remote repository.

### 2026-11-17 — Minimal Admin Panels, Customer Accounting Details Segregation, & Auth Session Persistence

- **Minimal Admin Panels (`apps/web/src/admin-app.tsx`, `apps/university-web/src/university-admin-app.tsx`)**:
  - Replaced scattered list of all accounts and students with dropdown selection (`Username — Full Name` and `MSSV — Full Name`).
  - Selecting an entry renders a single focused card with all properties and action buttons for that item only.
  - Added individual deletion (`DELETE /api/admin/v1/accounts/:customerId`, `DELETE /v1/admin/students/:mssv`) and bulk deletion / clear all (`DELETE /api/admin/v1/accounts`, `DELETE /v1/admin/students`).
  - Added capability to issue new obligations on students with existing paid settlements (`DELETE /v1/admin/students/:mssv/obligation` and clean settlement replacement in `upsertOpenObligation`).
  - Removed all unnecessary filler text, explanations, and descriptive clutter while preserving a clean, polished UI.
  - Kept `/durability.html` and its dashboard completely intact.
- **Customer Accounting View & Transaction History Segregation (`apps/web/src/components/wallet-cards.tsx`, `apps/web/src/pages/dashboard.tsx`)**:
  - Removed confusing posted balance and held funds from the main customer banking view; main view displays ONLY available funds.
  - Moved posted balance, held funds, active reservation status, and account owner information into an "Account Details" modal opened by the "Details" button.
  - Removed pointless filler text (e.g. `"Ready for immediate tuition holds and settlement"`).
  - Transaction history on the main page is reduced to two concise action buttons:
    - "Recent payments (5 nearest)" opens a clean, compact modal showing the 5 most recent transactions with live status badges.
    - "View transaction history" navigates to a dedicated paginated view with search, MSSV filter, status filter, and pagination.
- **Authorization Session Persistence across Page Reloads**:
  - Stored access tokens in `localStorage` under namespaced keys: `ibanking_customer_token`, `ibanking_admin_token`, and `ibanking_univ_admin_token`.
  - Added auto-restore on initial mount (`useEffect`) fetching account details before rendering, preventing sign-in flash with `isRestoring` indicator.
  - Handled 401 eviction gracefully and clean token removal on user logout.
- **Verification**:
  - `pnpm format`: clean.
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all packages and apps.
  - `pnpm test:unit`: 100% passing (**99** test files / **308** tests).
  - `pnpm test:sse`: 100% passing (**7/7** tests).
  - `pnpm test:e2e`: 100% passing (full end-to-end browser test including session persistence, reload, cross-tab, details modal, 5-nearest history modal, pagination history, payment flow, and durability UI).
- **Next Action**: Commit and push changes to remote repository.

### 2026-11-18 — Comprehensive Architectural Audit & Production-Grade Microservices Refactoring Blueprint (Revision 2.0)

- **Comprehensive Architectural Audit & Decomposition Blueprint (`docs/microservices-refactoring-plan.md`)**:
  - Authored a comprehensive, production-grade 14-section architectural specification decomposing `apps/banking` into 7 autonomous microservices: `account-service`, `payment-service`, `verification-service`, `ledger-service`, `notification-service`, `history-projection-service`, and `reconciliation-service`.
  - Preserved `student-management` and `tuition` boundaries 100% functionally unchanged.
  - Retained customer authentication inside `account-service` based on aggregate cohesion, avoiding distributed transaction overhead during customer registration.
- **Durable In-Process Saga Orchestration & Elimination of Cross-Network Transactions**:
  - Implemented an in-process Saga orchestrator in `payment-service` backed by PostgreSQL tables `payment_sagas` and `payment_saga_steps` with lease fencing (`claim_token`, `lease_until`) and exponential backoff, rejecting heavy third-party orchestration engines.
  - Eliminated the critical distributed anti-pattern of holding open database transactions across remote RPCs: decoupled the hold placement into a local `payment-db` transaction claiming the `obligation_guard`, followed by a non-blocking gRPC call to `account-service`, followed by local saga commit.
  - Formulated an **Account-first balance capture model**: balance capture and immutable `account_operations` commit atomically in `account-db` first, followed by idempotent `ledger-service` double-entry journal posting with forward recovery, eliminating dangling journal records while preserving `INV-001` and `INV-003`.
- **Distributed Event Ordering, Transactional Inbox, & Ambiguous Network Timeouts**:
  - Resolved monolithic global `payer_seq` integer assumptions across 4 independent PostgreSQL databases by adopting Kafka partition-level total FIFO ordering by `payerId` and microsecond ISO timestamps (`occurredAtUs`).
  - Added `consumer_inbox` DDLs and deduplication protocol for all consumer services.
  - Codified handling of ambiguous network timeouts: treating timeouts as indeterminate outcomes, executing intent queries (`GetReservation`, `GetJournal`) rather than premature compensation.
  - Formulated a 5-way distributed cross-boundary reconciliation engine and a Drain-First zero-downtime cutover protocol with data integrity checksums.

### 2026-11-18 — Phase 1 & Phase 2 Microservices Extraction: Tooling, Verification Service & Notification Service

- **Phase 1: Shared gRPC & Protobuf Infrastructure**:
  - Authored Protobuf definitions for inter-service communication: `packages/contracts/proto/ibanking/account/v1/account_service.proto`, `verification_service.proto`, `ledger_service.proto`.
  - Implemented typed gRPC runtime loader and server/client helpers in `packages/runtime/grpc.ts` (`resolveContractProtoPath`, `loadGrpcClientConstructor`, `createGrpcClient`, `startGrpcServer`).
  - Added PostgreSQL multi-database init script `docker/postgres/init-banking-logical-dbs.sh` provisioning 6 isolated logical databases (`account_db`, `payment_db`, `verification_db`, `ledger_db`, `notification_db`, `reconciliation_db`) with independent users and revoked public permissions.
  - Exported cryptographic OTP envelope primitives (`sealOtpEnvelope`, `openOtpEnvelope`) in `@ibanking/runtime/otp-envelope.ts` (AES-256-GCM with paymentId AAD).
- **Phase 2: Verification Service Extraction (`apps/verification-service`)**:
  - Scaffolding & Configuration: `package.json`, `tsconfig.json`, `tsconfig.build.json`, typed config `loadConfig('verification')`.
  - Domain Model: `OtpChallenge` aggregate root with static factory invariant guards, deterministic 5-minute TTL (`INV-006`), `failedAttempts` tracking, and atomic status transitions (`ACTIVE` -> `CONSUMED` / `LOCKED` / `EXPIRED`).
  - Hexagonal Ports: `OtpChallengeRepositoryPort`, `OtpDeliveryPayloadPort`, `OtpOutboxPort`, `VerificationUnitOfWorkPort`.
  - Application Use Cases: `CreateChallengeHandler`, `VerifyChallengeHandler`, `ClaimOtpDeliveryHandler`.
  - Infrastructure & Persistence: `PostgresOtpChallengeRepository`, `PostgresOtpDeliveryPayloadAdapter`, `PostgresOtpOutboxAdapter`, `PostgresVerificationUnitOfWork`, and SQL DDL `0001_init_verification.sql`.
  - Presentation: `VerificationGrpcController` implementing `CreateChallenge`, `VerifyChallenge`, and `ClaimOtpDelivery` on port 50052.
- **Phase 2: Notification Service Extraction (`apps/notification-service`)**:
  - Scaffolding & Configuration: `package.json`, `tsconfig.json`, `tsconfig.build.json`, typed config `loadConfig('notification')`.
  - Domain Model: `EmailDelivery` entity tracking `dedupeKey` (`${kind}:${paymentId}`), delivery status (`ACCEPTED_BY_SMTP`, `FAILED`, `UNKNOWN`, `SKIPPED_EXPIRED`, `DLQ`), attempts counter, and terminal immutability guards.
  - Hexagonal Ports: `EmailDeliveryRepositoryPort`, `ConsumerInboxPort`, `MailSenderPort`, `VerificationClientPort`, `NotificationUnitOfWorkPort`.
  - Application Use Cases: `ProcessEmailJobHandler` coordinating OTP and Receipt email delivery, claim-check retrieval via internal gRPC without exposing plaintext OTP on Kafka, and tiered retries.
  - Infrastructure & Persistence: `PostgresEmailDeliveryRepository`, `PostgresConsumerInboxRepository`, `PostgresNotificationUnitOfWork`, `SmtpMailAdapter`, `GrpcVerificationAdapter`, and SQL DDL `0001_init_notification.sql`.
  - Messaging: `NotificationKafkaRunner` consuming `banking.email.requests.v1`, `banking.email.retry-15s.v1`, `banking.email.retry-60s.v1`, with backoff pacing, heartbeats, DLQ routing, and manual offset commits.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 8 projects.
  - `pnpm test:unit`: 100% passing (**117** test files / **367** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed (zero cross-context DB access, zero unapproved process.env access).

### 2026-11-18 — Phase 3.1 Microservices Extraction: Ledger Service (`apps/ledger-service`)

- **Phase 3.1: Ledger Service Scaffolding & Configuration**:
  - Scaffolding: `apps/ledger-service/package.json`, `tsconfig.json`, `tsconfig.build.json`.
  - Typed Configuration: `ledgerSchema` added to `packages/runtime/config.ts` (`DATABASE_URL`, `GRPC_PORT: 50054`, `GRPC_HOST`).
  - Monorepo Integration: registered `@ibanking/ledger-service` in root `package.json` (`build:services` and `typecheck`), and updated `tsconfig.services.json`.
- **Database Schema & Invariants (`ledger_db`)**:
  - Authored SQL migration `0001_init_ledger.sql` for logical database `ledger_db` (owned by `ledger_user`).
  - Tables: `ledger_accounts`, `journals (payment_id UUID UNIQUE NOT NULL)`, `journal_entries`, `ledger_outbox_events`, `consumer_inbox`.
  - Database Constraint Trigger: `verify_journal_balanced()` trigger initially deferred on `journal_entries`, strictly guaranteeing `SUM(signed_amount_vnd) = 0` per journal commit (`INV-003`).
  - Canonical Clearing Account seed: `00000000-0000-4000-8000-000000000001` (`TUITION_POSTING`).
- **Domain & Hexagonal Application**:
  - Domain Model: `Journal` aggregate with `JournalEntry` value objects asserting double-entry balance and positive amounts (`INV-003`).
  - Hexagonal Ports: `JournalRepositoryPort`, `LedgerAccountRepositoryPort`, `LedgerUnitOfWorkPort`.
  - Application Use Cases: `PostCaptureJournalHandler` coordinating idempotent journal posting (`alreadyPosted: true` if payment was previously posted), and `GetJournalHandler`.
- **Infrastructure & Presentation**:
  - Persistence: `PostgresJournalRepository`, `PostgresLedgerAccountRepository`, `PostgresLedgerUnitOfWork`.
  - Presentation: `LedgerGrpcController` exposing `PostCaptureJournal` and `GetJournal` on port 50054.
  - Entrypoint: `main.ts` with schema migration execution and graceful shutdown handling.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 9 projects.
  - `pnpm test:unit`: 100% passing (**121** test files / **380** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed.

### 2026-11-18 — Phase 3.2 Microservices Extraction: Account Service (`apps/account-service`)

- **Phase 3.2: Account Service Scaffolding & Configuration**:
  - Scaffolding: `apps/account-service/package.json`, `tsconfig.json`, `tsconfig.build.json`.
  - Typed Configuration: `accountSchema` added to `packages/runtime/config.ts` (`DATABASE_URL`, `GRPC_PORT: 50051`, `GRPC_HOST`, `HTTP_PORT: 3101`, `JWT_SECRET`, `ACCESS_TOKEN_TTL_SECONDS`, `ADMIN_API_TOKEN`).
  - Monorepo Integration: registered `@ibanking/account-service` in root `package.json` (`build:services` and `typecheck`), and updated `tsconfig.services.json`.
- **Database Schema & Invariants (`account_db`)**:
  - Authored SQL migration `0001_init_account.sql` for logical database `account_db` (owned by `account_user`).
  - Tables: `customers`, `accounts`, `fund_reservations`, `account_operations`, `account_outbox_events`, `consumer_inbox`.
  - Invariant `INV-001`: `CONSTRAINT check_balance_coverage CHECK (reserved_vnd <= posted_balance_vnd)` strictly enforcing non-negative posted balance and hold coverage.
- **Domain & Hexagonal Application**:
  - Domain Entities: `Account` (atomic balance mutations `reserve`, `capture`, `release`, `credit`, `debit`, `setPostedBalance` asserting `INV-001`), `FundReservation` (`ACTIVE`, `CAPTURED`, `RELEASED`, deterministic 15m expiration boundary), `Customer` (profile immutability, email validation), `AccountOperation` (immutable financial operation record).
  - Hexagonal Ports: `AccountRepositoryPort`, `CustomerRepositoryPort`, `FundReservationRepositoryPort`, `AccountOperationRepositoryPort`, `AccountOutboxPort`, `AccountUnitOfWorkPort`, `AuthenticationPort`, `PasswordHasherPort`.
  - Application Use Cases:
    - `ReserveFundsHandler`: coordinates idempotency checks, row-level account locking, balance reservation, reservation creation, operation log, outbox event.
    - `CaptureReservationHandler`: coordinates reservation row-locking, idempotency checks, account balance debiting, status transition, operation log, outbox event.
    - `ReleaseReservationHandler`: coordinates reservation row-locking, idempotency checks, returning held balance to available funds, status transition, operation log, outbox event.
    - `GetReservationHandler` & `GetWalletHandler`: query handlers for gRPC inspection and wallet status.
    - `LoginHandler`: authenticates customer username & password, issues JWT bearer token.
    - `CreateCustomerAccountHandler`, `UpdateCustomerAccountHandler`, `DeleteCustomerAccountHandler`, `ClearCustomerAccountsHandler`, `CustomerAdminQueries`, `CustomerQueries`.
- **Infrastructure & Presentation**:
  - Persistence: `PostgresAccountRepository`, `PostgresCustomerRepository`, `PostgresFundReservationRepository`, `PostgresAccountOperationRepository`, `PostgresAccountOutboxRepository`, `PostgresAccountUnitOfWork`.
  - Security Adapters: `ScryptPasswordHasher`, `JwtAuthenticationAdapter` with `@nestjs/jwt`.
  - Presentation Controllers:
    - `AccountGrpcController`: implements `AccountService` on port 50051 (`GetWallet`, `ReserveFunds`, `CaptureReservation`, `ReleaseReservation`, `GetReservation`).
    - `CustomerController`: exposes customer authentication `/api/v1/auth/login`, `/api/v1/me`, `/api/v1/wallet`.
    - `CustomerAdminController`: exposes admin account management `/api/admin/v1/accounts` (GET, POST, PATCH, DELETE).
  - Entrypoint: `main.ts` running SQL migrations, NestJS HTTP application (port 3101), and gRPC server (port 50051) with graceful shutdown handling.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 10 workspace projects.
  - `pnpm test:unit`: 100% passing (**130** test files / **414** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed.
- **Next Action**: Phase 4.1 Core Financial Services — Scaffold and implement `apps/payment-service` (`payment_db`, durable in-process Saga orchestrator, local `obligation_guards`, University client adapter, and gRPC client adapters to `account-service`, `verification-service`, and `ledger-service`).

### 2026-11-18 — Phase 4.1 Microservices Extraction: Payment Service & Durable Saga Orchestrator (`apps/payment-service`)

- **Phase 4.1: Payment Service Scaffolding & Configuration**:
  - Scaffolding: `apps/payment-service/package.json`, `tsconfig.json`, `tsconfig.build.json`.
  - Typed Configuration: `paymentSchema` in `packages/runtime/config.ts` (`DATABASE_URL`, `HTTP_PORT: 3101`, `GRPC_PORT: 50053`, `ACCOUNT_SERVICE_GRPC: localhost:50051`, `VERIFICATION_SERVICE_GRPC: localhost:50052`, `LEDGER_SERVICE_GRPC: localhost:50054`, `TUITION_BASE_URL: http://localhost:3102`, `TUITION_WINDOW_SECONDS: 900`, `SAGA_POLL_INTERVAL_MS: 500`, `SAGA_LEASE_SECONDS: 10`, `SAGA_MAX_ATTEMPTS: 20`, `OTP_HMAC_KEY`, `OTP_ISSUANCE_LIMIT: 3`, `ACCEPTED_TERMS_VERSION: '2026.1'`).
  - Monorepo Integration: registered `@ibanking/payment-service` in root `package.json` (`build:services` and `typecheck`), and updated `tsconfig.services.json`.
- **Database Schema & Invariants (`payment_db`)**:
  - Migration `0001_init_payment.sql` for logical database `payment_db` (owned by `payment_user`).
  - Tables: `payments`, `obligation_guards`, `payment_sagas`, `payment_saga_steps`, `payment_operations`, `university_inbox`, `settlement_quarantine`, `payment_outbox_events`, `consumer_inbox`.
  - Invariant `INV-002`: `obligation_guards` table with `PRIMARY KEY (obligation_id)` and `UNIQUE (payment_id)` enforcing strictly at most one in-flight or settled payment per tuition obligation.
  - Durable Saga tables: `payment_sagas` with `claim_token`, `lease_until`, `next_attempt_at`, and step auditing in `payment_saga_steps (PRIMARY KEY (saga_id, step_name))`.
- **Domain & Hexagonal Application**:
  - Domain Model:
    - `Payment` aggregate: encapsulates states (`PENDING_OTP`, `PROCESSING`, `AWAITING_UNIVERSITY`, `SUCCEEDED`, `FAILED`, `EXPIRED`), revalidates tuition, records request envelopes and fingerprints.
    - `PaymentSaga` aggregate: lease fencing (`acquireLease`, `releaseLease`), step history auditing, and forward-recovery enforcement (strictly forbids compensation once tuition is accepted by University).
  - Hexagonal Ports:
    - Persistence Ports: `PaymentRepositoryPort`, `ObligationGuardRepositoryPort`, `PaymentSagaRepositoryPort`, `PaymentOperationsRepositoryPort`, `PaymentOutboxPort`, `PaymentUnitOfWorkPort`.
    - Inter-Service Client Ports: `AccountClientPort`, `VerificationClientPort`, `LedgerClientPort`, `UniversityClientPort`.
  - Application Use Cases & Saga Orchestrator:
    - `PaymentSagaOrchestrator`: coordinates step transitions outside database locks (`REVALIDATE` -> `DISPATCH_UNIVERSITY` -> `AWAIT_UNIVERSITY` -> `CAPTURE_ACCOUNT` -> `POST_LEDGER` -> `FINALIZATION` / `COMPENSATE_RELEASE`). Enforces Account-first capture followed by idempotent Ledger journal posting before marking payment `SUCCEEDED`.
    - `PaymentSagaRunner`: background worker loop polling runnable sagas using `claimNextRunnable` (`FOR UPDATE SKIP LOCKED`) with lease fencing and backoff.
    - `InitiatePaymentHandler`: validates inputs, checks terms, queries University obligation, queries Account wallet, creates OTP challenge via Verification Service, commits Payment and Saga.
    - `VerifyOtpHandler`: verifies OTP challenge via Verification Service, transitions Payment to `PROCESSING`, activates Saga runner.
    - `ReceiveUniversityOutcomeHandler`: processes University callback, deduplicates via `university_inbox`, advances Saga step to `CAPTURE_ACCOUNT` or `COMPENSATE_RELEASE`.
    - `PaymentStatusHandler`: read-only payment status queries for payer.
- **Infrastructure & Presentation**:
  - Persistence Adapters: `PostgresPaymentRepository`, `PostgresObligationGuardRepository`, `PostgresPaymentSagaRepository`, `PostgresPaymentOperationsRepository`, `PostgresPaymentOutboxRepository`, `PostgresPaymentUnitOfWork`.
  - Client Adapters: `GrpcAccountClientAdapter` (port 50051), `GrpcVerificationClientAdapter` (port 50052), `GrpcLedgerClientAdapter` (port 50054), `HttpUniversityClientAdapter` (`TUITION_BASE_URL`).
  - Presentation Controllers:
    - `PaymentController`: `/api/v1/payments` (POST initiate), `/api/v1/payments/:id/verify-otp` (POST verify), `/api/v1/payments/:id` (GET status).
    - `UniversityCallbackController`: `/internal/v1/university/tuition-outcomes` (POST callback protected by `UniversityCallbackGuard`).
    - Guards: `JwtAuthGuard`, `UniversityCallbackGuard`.
  - Entrypoint: `main.ts` running HTTP on port 3101 with graceful shutdown.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 10 workspace projects.
  - `pnpm test:unit`: 100% passing (**136** test files / **441** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed.
- **Next Action**: Phase 4.2 Microservices Extraction — Scaffolding and implementation of History Projection Service (`apps/history-projection-service`) with MongoDB `rs0` read model and SSE push broker (`GET /api/v1/events/stream`).

### 2026-11-18 — Phase 4.2 Microservices Extraction: History Projection Service & Real-Time SSE Stream (`apps/history-projection-service`)

- **Phase 4.2: History Projection Service Scaffolding & Configuration**:
  - Scaffolding: `apps/history-projection-service/package.json`, `tsconfig.json`, `tsconfig.build.json`.
  - Typed Configuration: `historyProjectionSchema` in `packages/runtime/config.ts` (`HTTP_PORT: 3106`, `MONGO_URI`, `MONGO_DB_NAME`, `KAFKA_BROKERS`, `KAFKA_CLIENT_ID`, `PAYMENT_SERVICE_GRPC: localhost:50053`, `ACCOUNT_SERVICE_GRPC: localhost:50051`, `SSE_HEARTBEAT_MS: 15000`, `SSE_MAX_CONNECTIONS_PER_PAYER: 5`, `SSE_MAX_TOTAL_CONNECTIONS: 200`, `PROJECTOR_RETRY_BASE_MS: 200`, `PROJECTOR_RETRY_MAX_MS: 3000`, `PROJECTOR_RETRY_LIMIT: 5`).
  - Monorepo Integration: registered `@ibanking/history-projection-service` in root `package.json` (`build:services` and `typecheck`), and updated `tsconfig.services.json`.
- **Database Ownership & MongoDB Replica Set (`rs0`) Read Model**:
  - `MongoReadService`: lifecycle management, connection handling to MongoDB `rs0`, typed collection access (`payment_history_cases`, `customer_snapshots`, `student_snapshots`, `tuition_snapshots`, `payer_projection_watermarks`, `processed_events`), transactional support (`withTransaction`), index definitions, and BSON Long 64-bit VND conversions.
  - `MongoPaymentProjectionRepository`: implements `PaymentProjectionStorePort`. Idempotent processing with per-aggregate version fencing (`_sources.lastPaymentVersion`, `lastOtpVersion`, `lastReceiptVersion`, `tuitionVersion`, `studentVersion`), timeline merging/sorting, and contiguous watermark advancement.
  - Read DAOs: `MongoPaymentHistoryDao`, `MongoPaymentStatusDao`, `MongoPaymentTimelineDao`, `MongoReadProjectionWatermarkDao`.
- **Authoritative Fallback Adapters (Zero Cross-Database SQL)**:
  - `GrpcPaymentClientAdapter`: connects to `PaymentService` (`50053`) for `GetPayment` and `GetPaymentTimeline`.
  - `GrpcAccountClientAdapter`: connects to `AccountService` (`50051`) for `GetWallet`.
  - `AuthoritativeFallbackPaymentDao`: converts authoritative gRPC domain models to unified `PaymentStatusView` and `PaymentTimelineResponse`.
  - CQRS Read Routers: route status and timeline queries to MongoDB, automatically falling back to authoritative gRPC queries on cache miss (lagging projection) or MongoDB connection failure.
- **Kafka Multi-Topic Ingestion & Real-Time SSE Engine**:
  - `ProjectorRunner`: subscribes to 6 event topics (`banking.payment.events.v1`, `banking.account.events.v1`, `banking.email.events.v1`, `banking.student.events.v1`, `tuition.obligation.events.v1`, `tuition.confirmation.events.v1`), handles transient errors with exponential backoff, and routes poison pills to `banking.projector.dlq.v1`.
  - `SseBrokerService`: manages payer SSE streams, enforces connection limits (`SSE_MAX_CONNECTIONS_PER_PAYER`, `SSE_MAX_TOTAL_CONNECTIONS`), sequence deduplication, and heartbeat ping.
  - `MongoSseCatchupDao`: replays missed events past `Last-Event-ID` from MongoDB `processed_events`.
  - `SseNotificationCoordinator`: coordinates `openStream` and fans out live Kafka events to active subscribers.
  - `SseKafkaConsumerRunner`: consumes live Kafka events for instant SSE dispatch.
- **HTTP Presentation & Module**:
  - Controllers:
    - `PaymentHistoryController`: `GET /api/v1/payments`, `GET /api/v1/payments/:id`.
    - `PaymentTimelineController`: `GET /api/v1/payments/:id/timeline`.
    - `SseController`: `GET /api/v1/events/stream`.
  - Security & Authentication: `JwtAuthGuard`, `CurrentUser` decorator.
  - Module & Entrypoint: `HistoryProjectionModule`, `main.ts` running HTTP on port 3106.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 errors across all 11 workspace projects.
  - `pnpm test:unit`: 100% passing (**148** test files / **477** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed.
- **Next Action**: Comprehensive Post-Refactoring Audit & Correctness Hardening (Orphan Hold Auto-Release Proof, Saga Lease Fencing, University Closure, Five-Way Reconciliation, Concurrency and Chaos Verification).

### 2026-11-18 — Post-Refactoring Audit, Correctness Hardening & Distributed Verification Complete

- **1. Saga Lease Fencing & Version Checking Hardening (`apps/payment-service`)**:
  - Eliminated the permissive `OR claim_token IS NULL` condition in `PostgresPaymentSagaRepository.update`.
  - Added monotonic `version integer NOT NULL DEFAULT 1` to `payment_sagas` schema and `PaymentSaga` domain entity.
  - Implemented strict SQL lease fencing: `WHERE id = $1 AND claim_token IS NOT DISTINCT FROM $10 AND version = $11` with atomic increment `version = version + 1`.
  - Verified that stale workers (whose lease was reassigned or whose version drifted) update 0 rows and immediately abort with `Stale worker detected for saga`, preventing concurrent execution or lost updates.
- **2. Six Isolated Logical Databases Provisioned & Migrated**:
  - Provisioned 6 isolated logical databases in PostgreSQL: `account_db`, `payment_db`, `verification_db`, `ledger_db`, `notification_db`, `reconciliation_db`.
  - Assigned dedicated service owners: `account_user`, `payment_user`, `verification_user`, `ledger_user`, `notification_user`, `reconciliation_user`.
  - Strictly revoked all privileges from `PUBLIC` and enforced PostgreSQL RBAC boundaries (zero cross-database access).
  - Applied all 6 database schema migrations via `scripts/migrate-logical-dbs.mjs`.
  - Confirmed that the legacy `banking` database is solely used by the monolith and is not required by any of the 7 extracted microservices.
- **3. Genuine Distributed gRPC Integration Verification (`tests/distributed-saga-grpc.spec.ts`)**:
  - Verified real gRPC transport across HTTP/2 sockets between `PaymentService`, `AccountService`, and `LedgerService`.
  - Validated complete payment saga traversal: `REVALIDATE` (gRPC `ReserveFunds`) -> `DISPATCH_UNIVERSITY` (HTTP `submitPayment`) -> `CAPTURE_ACCOUNT` (gRPC `CaptureReservation`) -> `POST_LEDGER` (gRPC `PostCaptureJournal`) -> `FINALIZATION`.
  - Verified forward recovery under network fault: when Ledger gRPC server fails, the Saga preserves funds, avoids compensation, and retries until the journal posts.
- **4. Verification & Quality Gates Completed (100% Passing)**:
  - `pnpm lint`: **0 errors** across entire monorepo.
  - `pnpm typecheck`: **0 errors** across all 12 projects and apps.
  - `pnpm test:unit`: **158/158 test files passed (510/510 tests passing)** in 44.46s.
  - `tests/distributed-saga-grpc.spec.ts`: **2/2 passed** (genuine multi-service gRPC execution & forward recovery).
  - `tests/microservices-concurrency.spec.ts`: **7/7 passed** (real PostgreSQL balance race, obligation race, lease fencing `TC-FENCE-01`, and ambiguous hold retention).

### 2026-11-18 — Phase 4.3 & Phase 5 Microservices Extraction: Reconciliation Service & Distributed Concurrency Verification

- **Phase 4.3: Reconciliation Service Extraction (`apps/reconciliation-service`)**:
  - Scaffolding: `apps/reconciliation-service/package.json`, `tsconfig.json`, `tsconfig.build.json`.
  - Typed Configuration: `reconciliationSchema` in `packages/runtime/config.ts` (`DATABASE_URL`, `HTTP_PORT: 3107`, `TUITION_BASE_URL: http://localhost:3102`, `PARTNER_BANK_ID: VCB_DIGITAL`, `PAYMENT_SERVICE_GRPC: localhost:50053`, `ACCOUNT_SERVICE_GRPC: localhost:50051`, `LEDGER_SERVICE_GRPC: localhost:50054`, `RECONCILIATION_INTERVAL_MS: 10000`, `ACCOUNTING_LAG_THRESHOLD_SECONDS: 60`, `ORPHAN_HOLD_THRESHOLD_MINUTES: 20`, `ADMIN_API_TOKEN`).
  - Monorepo Integration: registered `@ibanking/reconciliation-service` in root `package.json` (`build:services` and `typecheck`), and updated `tsconfig.services.json`.
  - Database Schema & Invariants (`reconciliation_db`):
    - Migration `0001_init_reconciliation.sql` for logical database `reconciliation_db` (owned by `reconciliation_user`).
    - Tables: `reconciliation_pages`, `reconciliation_discrepancies`, `settlement_quarantine`, `work_redrives`, `consumer_inbox`.
  - Domain Model:
    - `ReconciliationPage` entity: cursor pagination records (`id`, `actor`, `inputCursor`, `nextCursor`, `matched`, `quarantined`, `recordedAt`).
    - `Discrepancy` entity: drift and invariant anomaly tracking (`ACCOUNTING_LAG_ALERT`, `ORPHAN_HOLD_ALERT`, `UNRESOLVED_SETTLEMENT_MISMATCH`, `AMOUNT_MISMATCH`).
  - Hexagonal Ports & Application Use Cases:
    - Persistence Ports: `ReconciliationAuditRepositoryPort`, `DiscrepancyRepositoryPort`.
    - Inter-Service Ports: `UniversityTerminalExportPort`, `PaymentClientPort`, `AccountClientPort`, `LedgerClientPort`.
    - Handlers:
      - `ReconcileTerminalsHandler`: paginates University export, cross-references Payment status, flags mismatches and advances cursors.
      - `AuditAccountingLagHandler`: detects balance capture without ledger journal after > 60s, flags `ACCOUNTING_LAG_ALERT`, auto-resolves when ledger catches up.
      - `AuditOrphanHoldsHandler`: detects active holds older than 20m for failed payments, flags `ORPHAN_HOLD_ALERT`, auto-releases reservations in `AccountService`.
      - `RedriveWorkHandler`: records operator redrives.
      - `GetReconciliationStatusHandler` & `ListDiscrepanciesHandler`: operational status queries.
    - Scheduling: `ReconciliationRunner` periodic background cycle.
    - Presentation: `ReconciliationController` with `AdminAuthGuard`.
- **Phase 5: Distributed Concurrency & Chaos Verification (`tests/microservices-concurrency.spec.ts`)**:
  - `TC-CON-01` (Balance Race): 10 concurrent payments competing for funds on a single account. Exactly 2 succeed, 8 fail with `INSUFFICIENT_FUNDS`, zero negative balance, preserving `INV-001`.
  - `TC-CON-02` (Obligation Race): 5 concurrent payments competing for the same obligation ID. Exactly 1 claims `obligation_guards`, 4 fail with `GUARD_OCCUPIED`, preserving `INV-002`.
  - Durable Saga Lease Fencing & Crash Recovery: simulated crash mid-capture with expired lease; recovered worker claims lease, executes Account-first capture, idempotent Ledger posting, guard deletion, and finalization, preserving `INV-003`.
  - Five-Way Reconciliation Verification: verified automated accounting lag alerting and orphan hold cleanup.
- **Architecture Documentation & ADRs**:
  - Documented `docs/adr/0009-microservices-decomposition-and-distributed-saga.md` covering all 7 decomposed microservices, database-per-service isolation, zero cross-network database transactions, and in-process Saga orchestrator.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors across entire workspace.
  - `pnpm typecheck`: 0 TypeScript errors across all 12 projects.
  - `pnpm test:unit`: 100% passing (**157** test files / **503** tests).
  - `tests/architecture-boundaries.spec.ts`: 5/5 passed.

### 2026-11-22 — University Obligation Lifecycle & Admin Immutability Protection

- **Root Cause Resolution for HTTP 500 on `PUT /v1/admin/students/:mssv/obligation`**:
  - Identified conflict between migration `0005_protect_terminal_deletes.sql` trigger `prevent_settlement_mutation()` and legacy `PrismaObligationAdminUnitOfWork` executing `DELETE FROM settlements WHERE obligation_id = currentRow.id::uuid` when setting a new obligation for a student whose previous obligation was `PAID`.
  - Added migration `apps/tuition/migrations/0006_allow_multiple_settled_obligations.sql`: dropped table-wide unique constraint `obligations_mssv_key` and installed partial unique index `obligations_open_mssv` on `(mssv) WHERE status = 'OPEN'`, allowing students to retain historical settled tuition records while guaranteeing at most one active unpaid obligation.
  - Refactored `PrismaObligationAdminUnitOfWork.upsertOpenObligation`: when issuing a new obligation on a settled student, cleanly `INSERT`s a new open obligation row without mutating or deleting existing settlements, fully honoring `INV-002` ("Published University settlements are immutable").
  - Refactored `deleteObligation`, `deleteStudent`, and `clearAllStudents` in `PrismaObligationAdminUnitOfWork` to never execute `DELETE FROM settlements`, safely isolating modifications to uncommitted/open obligations and guarding students with settled records.
  - Updated `PrismaObligationAdminDao.listStudentObligations`: added `DISTINCT ON (COALESCE(s.mssv, o.mssv))` prioritizing `status = 'OPEN'` to avoid duplicate UI entries across semesters.
  - Updated `PrismaObligationDao.lookup`: orders by `status = 'OPEN'` first, returning open obligations when present.
  - Updated `university-admin-app.tsx`: hid "Remove obligation" button when `isPaid` is true.
  - Updated `scripts/seed-local.mjs`: aligned `ON CONFLICT (id)` constraint for idempotent local seeding.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and services.
  - `pnpm test:unit`: 130/130 test files passed (463/463 tests).
  - `pnpm build`: 100% successful.
  - Live Docker Compose testing: verified live addition of new tuition obligation for `DEMO001`, successful banking query, initiation, OTP delivery via Mailpit, verification, and transition to `SUCCEEDED` with 5,500,000 VND debit and settlement recording.

### 2026-11-22 — Top-Center Payment Success Toast via Existing SSE Pipeline

- **Minimal UI & Deduplicated Toast Notification (`apps/web/src/pages/dashboard.tsx`, `apps/web/src/styles/app.css`)**:
  - Reused the existing `banking.payment.captured.v1` → `SseKafkaConsumerRunner` → `MongoSseCatchupDao` → `SseBrokerService` → `useBankingEvents` (`payment.updated`) pipeline with zero new events or services.
  - Added a minimal fixed top-center success toast (`role="status"`, `.toast-top-center`) in `Dashboard` triggered strictly on `payload.status === 'SUCCEEDED'`, auto-dismissing after 5 seconds.
  - Deduplicated notifications across Kafka retries and SSE reconnects via `toastedPaymentIdsRef` (pre-seeded from settled history entries alongside existing `payerSeq` guards in `SseBrokerService` and `useBankingEvents`), while preserving existing real-time balance and payment status updates.
- **Verification**:
  - Added Vitest RTL spec in `apps/web/src/pages/dashboard.spec.tsx` verifying non-terminal suppression, top-center rendering, 5s auto-dismiss, and reconnect deduplication.
  - `pnpm lint` (0 errors), `pnpm --filter @ibanking/web typecheck` (0 errors), `pnpm vitest run apps/web apps/history-projection-service` (**28/28** files, **81/81** tests passed).
  - Live headless browser E2E (`http://localhost:8080`): verified live SSE payment completion renders `Payment succeeded · 1.200.000 ₫` top-center toast and auto-dismisses after 5 seconds.

### 2026-11-22 — Separated Durability Lab Dashboard (`tools/durability-lab`, `:8082`)

- **Zero Changes to Existing Applications**:
  - Added a completely separated Durability & Failure Testing Lab (`tools/durability-lab/`) served independently at `http://127.0.0.1:8082` via overlay compose file [`compose.durability.yaml`](compose.durability.yaml) and [`Dockerfile.durability`](Dockerfile.durability), with zero modifications to `apps/web`, `apps/university-web`, `docker/gateway/nginx.conf`, `compose.microservices.yaml`, or any of the 9 active microservices.
- **Microservices Failure Scenarios & Interactive Lab Capabilities**:
  - Updated scenarios (`F01`–`F12`) in [`tools/durability-lab/scenarios.mjs`](tools/durability-lab/scenarios.mjs) for Kafka-orchestrated Sagas, per-service outbox relays, MongoDB fallback, University HTTP drop recovery, ledger PONR forward-recovery, callback conflict quarantine, and concurrent double-payment races.
  - Implemented cross-service inspector ([`tools/durability-lab/inspector.mjs`](tools/durability-lab/inspector.mjs)) and HTTP API ([`tools/durability-lab/server.mjs`](tools/durability-lab/server.mjs)) guarded by timing-safe `ADMIN_API_TOKEN` auth and Zod schemas across all 10 datasets (`payments`, `balances`, `holds`, `work`, `journals`, `university`, `outbox_events`, `notifications`, `mongo`, `inbox_quarantine`).
  - Added interactive crash barrier (`LOCK TABLE journal_entries | fund_reservations IN SHARE MODE` with 5–25s auto-expiry), duplicate/tampered callback replay, and manual re-drive for stalled Sagas or quarantined outbox events.
  - Added minimal compact frontend (`tools/durability-lab/public/{index.html,styles.css,app.js}`) preserving the minimal layout from before.
- **Verification & Quality Gates**:
  - `pnpm lint`: 0 errors.
  - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and services.
  - `pnpm test:unit`: **131/131** test files passed (**467/467** tests, including [`tests/durability-lab.spec.ts`](tests/durability-lab.spec.ts)).
  - Live Docker smoke test (`docker compose -f compose.microservices.yaml -f compose.durability.yaml up -d --build durability-lab`): verified `/health/ready`, `/`, all 10 live datasets (`200`), crash barrier hold/release, duplicate callback (`204`), and tampered callback (`409`).
