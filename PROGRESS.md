# Implementation Progress

**Current phase:** Phase 7B complete, awaiting owner code review.

The owner approved the hold-first, asynchronous University workflow, bounded University acceptance with durable closure, and evidence-gated Kafka and history projection. ADR-0006 is the active workflow ADR. The Banking and University domain refactor review gates precede Phase 8.

## Task log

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
