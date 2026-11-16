# iBanking Tuition Payment — Enterprise Clean Architecture & Event-Driven Platform

> **Status:** Complete Enterprise Scale-Out Implementation — **3 Bounded Contexts** (`Banking`, `Tuition Management`, `Student Management`), **Hexagonal Architecture & Rich DDD**, **Debezium 50ms WAL CDC + Apache Kafka (`@confluentinc/kafka-javascript` / `librdkafka`)**, **6-Collection MongoDB `rs0` CQRS Read Projection with Watermark Fallback**, **Kafbat UI**, **Nginx Edge API Gateway**, **React 19 Web + Admin Console**, and **Full Automated Test & Fault-Injection Suites**.

---

## Table of Contents

- [1. System Overview & Financial Invariants](#1-system-overview--financial-invariants)
  - [Bounded Contexts & Ownership](#bounded-contexts--ownership)
  - [Core Invariants](#core-invariants)
- [2. Architecture & Visual Diagrams](#2-architecture--visual-diagrams)
  - [2.1 System Context, Containers & Runtime Deployment](#21-system-context-containers--runtime-deployment)
  - [2.2 Data Models & Bounded-Context ERDs](#22-data-models--bounded-context-erds)
  - [2.3 Internal Components (C4 Level 3)](#23-internal-components-c4-level-3)
  - [2.4 Use Cases, End-to-End Sequence & State Machines](#24-use-cases-end-to-end-sequence--state-machines)
  - [2.5 Multi-Context Debezium CDC, Kafka & MongoDB CQRS Projection](#25-multi-context-debezium-cdc-kafka--mongodb-cqrs-projection)
  - [2.6 Financial Correctness, Concurrency & Failure Recovery](#26-financial-correctness-concurrency--failure-recovery)
- [3. Setup & Local Deployment](#3-setup--local-deployment)
  - [3.1 Prerequisites](#31-prerequisites)
  - [3.2 Environment Configuration](#32-environment-configuration)
  - [3.3 Start the Enterprise Stack](#33-start-the-enterprise-stack)
  - [3.4 Service Endpoints, Ports & Gateway Routes](#34-service-endpoints-ports--gateway-routes)
- [4. Seeded Accounts, Students & Tokens](#4-seeded-accounts-students--tokens)
- [5. User Manual](#5-user-manual)
  - [5.1 Customer Tuition Payment Walkthrough](#51-customer-tuition-payment-walkthrough)
  - [5.2 Registrar / Admin Console (`/admin.html`)](#52-registrar--admin-console-adminhtml)
  - [5.3 Kafka, Debezium & Read-Model Operations](#53-kafka-debezium--read-model-operations)
- [6. Codebase Layout & Engineering Standards](#6-codebase-layout--engineering-standards)
- [7. Testing & Quality Gates](#7-testing--quality-gates)
- [8. Documentation Map & Reading Order](#8-documentation-map--reading-order)

---

## 1. System Overview & Financial Invariants

iBanking Tuition Payment is an enterprise-grade simulated tuition payment platform modeled on TDTU's iBanking specification and SOA engineering standards. Every financial state transition is owned strictly by its bounded context, enforced inside pure TypeScript domain aggregates, and synchronized across services via transactional outboxes, PostgreSQL logical WAL CDC (Debezium), and Apache Kafka.

### Bounded Contexts & Ownership

| Bounded Context        | Service & Port                                  | Authoritative Database                                                 | Primary Responsibilities                                                                                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Banking**            | `banking` (`:3101`) + Workers (`:3111`–`:3113`) | `banking-db` (PostgreSQL 16) + `banking-read-mongo` (`rs0` Projection) | Customer authentication, wallet holds & double-entry ledger, encrypted `otp_outbox`, payment initiation/verification, settlement orchestration, email notifications, real-time Kafka→SSE notifications (`GET /api/v1/events/stream`), and CQRS history/status/timeline reads |
| **Tuition Management** | `tuition` (`:3102`)                             | `tuition-db` (PostgreSQL 16)                                           | Tuition obligations, idempotent confirmation admission (`confirmation_operations`), settlement execution (`settlements`), local `student_snapshots` sync from Kafka, and durable callbacks/export                                                                            |
| **Student Management** | `student` (`:3103`)                             | `student-db` (PostgreSQL 16)                                           | Authoritative student directory (`students`), bulk imports, enrollment status & faculty management, and `student.profile.events.v1` compacted CDC publishing                                                                                                                 |
| **Edge & Frontend**    | `gateway` (`:8080`), `web` (`:3100`)            | —                                                                      | Nginx reverse proxy (`X-Request-ID`), Customer Payment Portal (`/`), and Registrar/Admin Console (`/admin.html`)                                                                                                                                                             |

### Core Invariants

- **`INV-001` (Wallet Coverage)**: Payer posted balances are non-negative integers (`bigint` VND), and active holds remain covered until explicit ledger capture or release.
- **`INV-002` (Single Settlement)**: At most one successful settlement per canonical tuition obligation (`tuition.obligations` + `tuition.settlements` row locks and version fencing).
- **`INV-003` (Double-Entry Ledger)**: Exactly one balanced double-entry debit/credit ledger posting per successful payment.
- **`INV-006` (Single-Use OTP)**: Verification codes are single-use, capped at a 5-minute TTL (`300s`), rate-limited, and encrypted at rest inside `bank.otp_outbox`.
- **Snapshot Immutability**: Historical payment receipts in MongoDB (`payment_history_cases`) retain point-in-time student and tuition metadata even if a student's name or faculty is updated later.

---

## 2. Architecture & Visual Diagrams

All **26** SVG diagrams in [`docs/diagrams/previews/`](docs/diagrams/previews/README.md) are generated reproducibly via `pnpm diagrams:build` and validated against live PostgreSQL migrations and MongoDB schemas via `pnpm diagrams:validate` ([ERD connector report](docs/diagrams/erd-connectors.md)).

### 2.1 System Context, Containers & Runtime Deployment

#### System Context (C4 Level 1)

![System Context](docs/diagrams/previews/04-context-map.svg)

#### Container Architecture (C4 Level 2)

![Container Architecture](docs/diagrams/previews/03-architecture.svg)

#### Runtime Deployment Topology (16-Container Stack)

![Runtime Deployment](docs/diagrams/previews/09-deployment.svg)

---

### 2.2 Data Models & Bounded-Context ERDs

Generated from [`docs/diagrams/02-erd.dbml`](docs/diagrams/02-erd.dbml) and [`docs/diagrams/02-mongodb-model.json`](docs/diagrams/02-mongodb-model.json), validated against all PostgreSQL migrations and `MongoReadService` via `pnpm diagrams:validate`, with exact column-port connector attachments checked in [`docs/diagrams/erd-connectors.md`](docs/diagrams/erd-connectors.md):

- **Three Logical Business ERDs** focused on core business entities and physical foreign keys (`banking-db`, `tuition-db`, `student-db`).
- **Cross-Context Logical References** proving zero cross-database foreign keys across service boundaries.
- **Physical Database Schema Appendix** covering all **30** PostgreSQL tables (business core, transactional outboxes, worker queues/redrives, idempotency, watermarks, quarantine, heartbeats).
- **MongoDB Consolidated Document Model** documenting all **6** collections in `banking_read` (`rs0`).

#### Banking Logical ERD (`banking-db`)

![Banking Logical ERD](docs/diagrams/previews/02-banking-erd.svg)

#### Tuition Management Logical ERD (`tuition-db`)

![Tuition Logical ERD](docs/diagrams/previews/02-university-erd.svg)

#### Student Management Logical ERD (`student-db`)

![Student Management Logical ERD](docs/diagrams/previews/02-student-erd.svg)

#### Cross-Context Logical References

![Cross-Context Logical References](docs/diagrams/previews/02-cross-context-erd.svg)

#### Physical Database Schema Appendix (All 30 Tables)

![Physical Database Schema Appendix](docs/diagrams/previews/02-physical-erd.svg)

#### MongoDB Consolidated CQRS Document Model (`banking_read` · `rs0`)

![MongoDB Read Model](docs/diagrams/previews/02-mongodb-read-model.svg)

---

### 2.3 Internal Components (C4 Level 3)

#### Banking Service & Workers

![Banking Components](docs/diagrams/previews/07-banking-components.svg)

#### Tuition Management Service

![Tuition Components](docs/diagrams/previews/08-university-components.svg)

#### Student Management Service

![Student Components](docs/diagrams/previews/21-student-components.svg)

---

### 2.4 Use Cases, End-to-End Sequence & State Machines

#### Business Use Cases

![Business Use Cases](docs/diagrams/previews/01-use-case.svg)

#### End-to-End Payment Sequence

![End-to-End Payment Sequence](docs/diagrams/previews/06-payment-sequence.svg)

#### Banking Payment & Hold Lifecycle

![Banking Payment States](docs/diagrams/previews/05-payment-state.svg)

#### Tuition Confirmation & Settlement States

![Tuition Operation States](docs/diagrams/previews/10-university-state.svg)

---

### 2.5 Multi-Context Debezium CDC, Kafka & MongoDB CQRS Projection

#### Multi-Context Debezium CDC & Kafka Topology (14 Topics, 50ms WAL Polling)

![Multi-Context Kafka Topology](docs/diagrams/previews/19-kafka-evolution.svg)

#### Consolidated MongoDB `rs0` CQRS Projection & Watermark Fallback

![MongoDB Consolidated Projection](docs/diagrams/previews/20-history-projection.svg)

---

### 2.6 Financial Correctness, Concurrency & Failure Recovery

| Ledger & Transactions                                                   | Concurrency & Replay                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ![Ledger Flow](docs/diagrams/previews/11-ledger-flow.svg)               | ![Concurrency Races](docs/diagrams/previews/13-concurrency.svg)    |
| ![Local Transactions](docs/diagrams/previews/12-local-transactions.svg) | ![Idempotency & Replay](docs/diagrams/previews/14-idempotency.svg) |

| Failure & Work Recovery                                              | Closure & Backpressure                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ![Critical Failures](docs/diagrams/previews/15-failure-sequence.svg) | ![Closure Reconciliation](docs/diagrams/previews/17-closure-reconciliation.svg) |
| ![Worker Lifecycle](docs/diagrams/previews/16-work-lifecycle.svg)    | ![Backpressure & Retries](docs/diagrams/previews/18-backpressure.svg)           |

---

## 3. Setup & Local Deployment

### 3.1 Prerequisites

- **Node.js** `>= 22.13.0` (22.x LTS)
- **pnpm** `10.33.2`
- **Docker** + **Docker Compose v2**

### 3.2 Environment Configuration

Copy the tracked development defaults before starting Docker Compose:

```powershell
Copy-Item .env.example .env
```

Key environment groups in [`.env.example`](.env.example):

| Variable Group      | Default Values                                                                                                                                                                                                                                 | Purpose                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Ports**           | `GATEWAY_PORT=8080`, `WEB_PORT=3100`, `BANKING_PORT=3101`, `TUITION_PORT=3102`, `STUDENT_PORT=3103`, `KAFKA_UI_PORT=8085`, `MAILPIT_UI_PORT=8125`, `DEBEZIUM_CONNECT_PORT=8083`, `KAFKA_EXTERNAL_PORT=19092`, `MONGO_READ_EXTERNAL_PORT=27017` | Host port bindings for gateway, services, brokers, and UIs    |
| **Databases**       | `BANKING_DB_*`, `TUITION_DB_*`, `STUDENT_DB_*`, `MONGO_READ_DB_NAME=banking_read`, `DATABASE_POOL_MAX=10`, `PRISMA_POOL_MAX=5`                                                                                                                 | Isolated PostgreSQL credentials/schemas + MongoDB replica set |
| **Auth & Security** | `ADMIN_API_TOKEN`, `BANK_PARTNER_TOKEN`, `TUITION_CALLBACK_TOKEN`, `BANKING_JWT_SECRET`, `OTP_HMAC_KEY`                                                                                                                                        | Bearer/service/HMAC tokens (local dev placeholders)           |
| **Kafka & Workers** | `SETTLEMENT_TRANSPORT_MODE=kafka`, `EMAIL_TRANSPORT_MODE=kafka`, `BANKING_WORKERS_MODE=external`, `READ_MODEL_MODE=read_with_watermark_fallback`, `EMAIL_RETRY_15S_MS=15000`, `EMAIL_RETRY_60S_MS=60000`                                       | Async CDC workers, retry delays, and CQRS watermark routing   |

### 3.3 Start the Enterprise Stack

```powershell
# 1. Install workspace dependencies
pnpm install --frozen-lockfile

# 2. Build and start all containers (waits for healthchecks + init jobs)
docker compose up --build --wait

# 3. Seed demo customer, students, and tuition obligation (idempotent)
pnpm seed:local
```

> **Note:** On startup, `kafka-topics-init` creates all **14** Kafka topics before services boot, and `debezium-init` registers the **3** Debezium PostgreSQL logical-replication connectors (`50ms` `poll.interval.ms`). All services run their own SQL migrations on boot.
>
> To stop the stack while keeping database volumes: `docker compose down`. To wipe volumes and start fresh: `docker compose down -v`.

### 3.4 Service Endpoints, Ports & Gateway Routes

#### Host-Exposed Services (`compose.yaml`)

| Service                     | Host URL / Address                                                | Notes                                                                            |
| --------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Nginx API Gateway**       | `http://localhost:8080`                                           | Primary entry point (`/` Web App, `/admin.html` Admin Console)                   |
| **Kafbat UI**               | `http://localhost:8085`                                           | Live Kafka brokers, 14 topics, 6 consumer groups, DLQs & Debezium Connect status |
| **Mailpit Web UI**          | `http://localhost:8125` (or `http://localhost:8080/mailpit/`)     | Inspect OTP emails and payment receipts                                          |
| **Debezium Connect API**    | `http://localhost:8083`                                           | REST control plane for `banking`, `tuition`, and `student` connectors            |
| **Web Dev/Preview Server**  | `http://localhost:3100`                                           | Direct React + Vite UI (prefer `:8080` in browser)                               |
| **Banking API**             | `http://localhost:3101`                                           | Direct Banking REST service                                                      |
| **Tuition API**             | `http://localhost:3102`                                           | Direct Tuition Management REST service                                           |
| **Student Management API**  | `http://localhost:3103`                                           | Direct Student Management REST service                                           |
| **Banking Workers**         | `:3111` (settlement), `:3112` (notification), `:3113` (projector) | Internal worker health endpoints                                                 |
| **Kafka External Listener** | `127.0.0.1:19092`                                                 | `SASL_PLAINTEXT`/local external listener for host tools/tests                    |
| **MongoDB `rs0`**           | `127.0.0.1:27017`                                                 | Single-node `rs0` replica set for `banking_read`                                 |

#### Nginx Gateway Routing ([`gateway/default.conf.template`](gateway/default.conf.template))

| Path Prefix             | Upstream Target                 | Purpose                                                                                            |
| ----------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `/api/v1/events/stream` | `http://banking:3101`           | Authenticated unbuffered SSE stream (`proxy_buffering off`, `gzip off`, `3600s` read/send timeout) |
| `/api/`                 | `http://banking:3101/api/`      | Customer auth, tuition lookup, payment initiation/OTP/status/history/timeline, admin customer API  |
| `/tuition-admin/`       | `http://tuition:3102/v1/admin/` | Registrar tuition obligation admin API                                                             |
| `/student-admin/`       | `http://student:3103/v1/admin/` | Registrar student directory admin API                                                              |
| `/health/`              | `http://banking:3101/health/`   | `/health/live`, `/health/ready`, `/health/tuition` probes                                          |
| `/mailpit/`             | `http://mailpit:8025`           | Proxied Mailpit UI + WebSocket updates                                                             |
| `/`                     | `http://web:3100`               | React frontend (`index.html`, `admin.html`)                                                        |

---

## 4. Seeded Accounts, Students & Tokens

Running `pnpm seed:local` ([`scripts/seed-local.mjs`](scripts/seed-local.mjs)) safely inserts idempotent development fixtures without overwriting existing rows:

| Entity                                      | Identifier / Username       | Password / Token                         | Initial State                                                                               |
| ------------------------------------------- | --------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Demo Payer** (`banking-db`)               | `demo`                      | `local-tuition-demo`                     | `Demo Payer`, email `payer@example.test`, posted balance **`1,000,000 VND`**                |
| **Student 1** (`student-db` & `tuition-db`) | `DEMO001`                   | —                                        | `Demo Student`, `Software Engineering`, `ACTIVE`, **`800,000 VND` OPEN** tuition obligation |
| **Student 2** (`student-db` & `tuition-db`) | `DEMO002`                   | —                                        | `Student Without Tuition`, `Information Systems`, `ACTIVE`, **no tuition obligation**       |
| **Admin Console** (`/admin.html`)           | `Authorization: Bearer ...` | `dev_admin_token_for_local_compose_only` | Full access to Customer, Student, and Tuition Admin APIs (`ADMIN_API_TOKEN`)                |

---

## 5. User Manual

### 5.1 Customer Tuition Payment Walkthrough

1. Open **`http://localhost:8080/`** in your browser.
2. **Sign In**: Enter username **`demo`** and password **`local-tuition-demo`**.
3. **Tuition Lookup**: Enter MSSV **`DEMO001`** (or test **`DEMO002`** to observe the zero-debt state). The dashboard displays student identity, faculty, and **`800,000 VND`** tuition due.
4. **Confirm & Request OTP**: Accept the **Terms & Conditions** checkbox and submit payment confirmation. Banking creates a `PENDING_OTP` hold (`INV-001`) and publishes an encrypted claim-check event via `otp_outbox` + Kafka.
5. **Retrieve OTP in Mailpit**: Open **`http://localhost:8080/mailpit/`** (or **`http://localhost:8125/`**) and copy the 6-digit OTP code (`INV-006`, valid for 5 minutes).
6. **Verify & Track Settlement (Real-Time SSE)**:
   - On sign-in, the dashboard opens an authenticated `GET /api/v1/events/stream` Server-Sent Events connection (`Live updates` badge) backed per API instance by `SseKafkaConsumerRunner` (`banking-sse-<instanceId>-v1`) and authoritative PostgreSQL snapshots (`PostgresSseCatchupDao`).
   - Paste the OTP and click **Verify**.
   - Without HTTP status polling, payment delivery updates (`ACCEPTED_BY_SMTP`), wallet hold/capture/release balance changes (`balance.updated`), and terminal outcomes (`payment.updated`) push live across all open tabs and API replicas after PostgreSQL commits (`Last-Event-ID` catch-up on reconnect, automatic bounded HTTP `Fallback sync` if Kafka/SSE degrades).
   - Once **`Paid`** (`SUCCEEDED`) renders, the wallet balance updates (`1,000,000` -> `200,000 VND`), the **Payment Timeline** displays completed milestones, and a separate **Payment Receipt** email arrives in Mailpit.
7. **Consolidated Payment History & Search**:
   - Filter history by search text, MSSV, or status.
   - Observe the read-source badge (**`Consolidated view`** when `x-read-source: read-db` is served by MongoDB `rs0`, or **`Write fallback`** when `x-read-source: write-fallback` routes directly to PostgreSQL during projection lag or MongoDB unavailability).

### 5.2 Registrar / Admin Console (`/admin.html`)

1. Open **`http://localhost:8080/admin.html`**.
2. Authenticate using the local `ADMIN_API_TOKEN`: **`dev_admin_token_for_local_compose_only`**.
3. Use the three admin panels:
   - **Customer Wallets** (`/api/v1/admin/customers`): Create payer accounts or top up balances.
   - **Student Management** (`/student-admin/students*`): Register or edit students (`fullName`, `faculty`, `enrollmentStatus`). Edits publish Debezium CDC events to `student.profile.events.v1` and sync `tuition-db.student_snapshots` + MongoDB `student_snapshots`, while historical payment receipts keep their point-in-time snapshot.
   - **Tuition Obligations** (`/tuition-admin/obligations`, `/tuition-admin/students/:mssv/obligation`): Issue new obligations or inspect existing tuition versions/statuses.

### 5.3 Kafka, Debezium & Read-Model Operations

- **Kafbat UI (`http://localhost:8085`)**: Inspect all **14** topics (`banking.domain.events.v1`, `banking.settlement.requests.v1`, `banking.settlement.signals.v1`, `banking.email.requests.v1`, `banking.email.retry.15s.v1`, `banking.email.retry.60s.v1`, `banking.email.dlq.v1`, `banking.projector.dlq.v1`, `tuition.obligation.events.v1`, `tuition.settlement.outcomes.v1`, `tuition.dlq.v1`, `student.profile.events.v1`, `student.dlq.v1`, `debezium.heartbeats.v1`), monitor the **6** active consumer groups, and inspect poisoned/dead-lettered messages in `.dlq.v1` topics.
- **Debezium Connectors (`http://localhost:8083/connectors`)**: Verify `banking-outbox-connector`, `tuition-outbox-connector`, and `student-outbox-connector` are `RUNNING`.
- **Rebuild MongoDB Read Model**: Replay authoritative PostgreSQL state into the 6 MongoDB `rs0` collections at any time:
  ```powershell
  pnpm build:services
  pnpm ops:rebuild-read-model
  ```
- **Runbook**: See [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md) for stalled-work recovery, DLQ inspection, and reconciliation procedures.

---

## 6. Codebase Layout & Engineering Standards

```text
f:/Desktop/iBanking/
├── apps/
│   ├── banking/              # Banking REST API (:3101) + settlement, notification & projector workers (:3111-3113)
│   ├── tuition/              # Tuition Management REST API (:3102) + WorkRunner + StudentSnapshotConsumer
│   ├── student-management/   # Student Management REST API (:3103)
│   └── web/                  # React 19 + Vite Customer Portal (/) & Admin Console (/admin.html)
├── packages/
│   ├── contracts/            # Shared Zod schemas, wire DTOs, event envelopes & timestamps
│   └── runtime/              # Config, Postgres pool, KafkaJS-compat (@confluentinc/kafka-javascript), WorkRunner, guards
├── debezium/                 # 3 Debezium outbox connectors (50ms poll) + init-kafka-and-connect.mjs
├── gateway/                  # Nginx reverse proxy configuration (default.conf.template)
├── scripts/                  # seed-local.mjs idempotent fixture seeder
├── tests/                    # Vitest architecture fitness, Compose integration, settlement, operations & Playwright E2E
├── tools/diagrams/           # Reproducible PlantUML, Graphviz DBML & Mermaid generators + validators
└── docs/                     # SRS, ADRs (0002-0008), OpenAPI specs, operations runbook & 26 SVG diagrams
```

- **Hexagonal Architecture & Rich DDD**: Pure TypeScript domain entities/value objects (`Payment`, `Money`, `CustomerWallet`, `TuitionObligation`, `ConfirmationOperation`, `Student`) enforce invariants via private constructors and factory methods (`create`, `reconstitute`) with zero NestJS/ORM imports.
- **CQRS with Watermark Consistency**: `CqrsReadRouter` checks `payer_projection_watermarks.maxContiguousSeq >= payer_watermarks.last_seq` before reading from MongoDB `rs0` (`x-read-source: read-db`), falling back transparently to PostgreSQL (`write-fallback`) on lag, rebuilds, or outage.
- **Post-Commit Multi-Instance SSE (`EventsModule`)**: `SseKafkaConsumerRunner` tails `banking.{payment,customer,email}.events.v1` using an instance-unique Kafka group (`banking-sse-<instanceId>-v1`) and refreshes connected local clients from authoritative PostgreSQL state with monotonic `payer_seq` deduplication and `Last-Event-ID` catch-up (`SSE_ENABLED`, `SSE_HEARTBEAT_MS`, `SSE_MAX_CONNECTIONS_PER_PAYER`, `SSE_MAX_TOTAL_CONNECTIONS`, `SSE_CATCHUP_LIMIT`).
- **Native Kafka Client**: All producers and consumers use `@confluentinc/kafka-javascript` (`librdkafka`) with `metadataMaxAge: 5_000` to eliminate cold-boot topic discovery stalls.

---

## 7. Testing & Quality Gates

All static, unit, integration, fault-injection, and browser E2E suites:

| Command                  | Scope                                                                                                            | Latest Verified Result                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm format:check`      | Prettier style check across `*.{ts,tsx,json,md}`                                                                 | Passed                                                       |
| `pnpm lint`              | ESLint across all workspaces                                                                                     | Passed (`0` errors)                                          |
| `pnpm diagrams:validate` | SQL migration parity, MongoDB model parity & ERD SVG port geometry across all **26** previews                    | Passed                                                       |
| `pnpm typecheck`         | TypeScript strict typecheck across services & web                                                                | Passed (`0` errors)                                          |
| `pnpm build`             | Prisma client generation + isolated `tsc -b` builds + Vite bundle                                                | Passed                                                       |
| `pnpm test:unit`         | Vitest unit, architecture fitness, SSE & RTL UI specs                                                            | **87** files / **278** tests passed                          |
| `pnpm test:legacy`       | Node test runner domain & config specs                                                                           | **15/15** passed                                             |
| `pnpm test:integration`  | Live 16-container Compose stack (CDC, MongoDB `rs0`, Kafbat UI, `write-fallback`, DLQs, admin APIs)              | **14/14** passed                                             |
| `pnpm test:sse`          | Live Nginx + Kafka SSE push, isolation, concurrent multi-tab, multi-instance, catchup, fault & latency benchmark | **7/7** passed (`26.89ms` min, `40.56ms` avg, `74.07ms` p95) |
| `pnpm test:settlement`   | Disposable fault harness concurrency & race tests (`ibanking-phase7`)                                            | **18/18** passed                                             |
| `pnpm test:operations`   | Disposable fault harness crash/callback recovery tests                                                           | **4/4** passed                                               |
| `pnpm test:e2e`          | Headless Playwright full payment, timeline, zero-polling & live cross-tab SSE flow                               | **1/1** passed                                               |

> Live Compose suites (`test:integration`, `test:settlement`, `test:operations`, `test:e2e`) require a running Docker Engine and `pnpm seed:local` (note: `test:settlement` and `test:operations` manage their own disposable `ibanking-phase7` Compose project).

---

## 8. Documentation Map & Reading Order

1. [`AGENTS.md`](AGENTS.md) — binding AI/engineering working agreement and architectural rules.
2. [`PROGRESS.md`](PROGRESS.md) — milestone history and latest verification ledger.
3. [`docs/00-source-analysis.md`](docs/00-source-analysis.md) & [`docs/01-srs.md`](docs/01-srs.md) — requirements and acceptance criteria.
4. [`docs/02-business-rules-and-open-decisions.md`](docs/02-business-rules-and-open-decisions.md) & [`docs/decision-review.md`](docs/decision-review.md) — financial invariants and approved decisions.
5. [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md) & [`docs/04-ddd-and-cqrs-model.md`](docs/04-ddd-and-cqrs-model.md) — bounded contexts, DDD, and CQRS model.
6. [`docs/05-engineering-standards.md`](docs/05-engineering-standards.md) — folder structure and coding standards.
7. [`docs/06-api-design.md`](docs/06-api-design.md), [`docs/openapi.yaml`](docs/openapi.yaml), [`docs/university-openapi.yaml`](docs/university-openapi.yaml), & [`docs/student-openapi.yaml`](docs/student-openapi.yaml) — HTTP/OpenAPI contracts.
8. [`docs/07-data-and-concurrency.md`](docs/07-data-and-concurrency.md) & [`docs/08-otp-and-reliability.md`](docs/08-otp-and-reliability.md) — locking, idempotency, OTP outbox, and retries.
9. [`docs/adr/`](docs/adr/0008-student-context-and-mongodb-read-projection.md) — Architecture Decision Records (`0002`, `0005`, `0006`, `0007`, `0008`).
10. [`docs/diagrams/README.md`](docs/diagrams/README.md), [`docs/diagrams/previews/README.md`](docs/diagrams/previews/README.md), & [`docs/diagrams/erd-connectors.md`](docs/diagrams/erd-connectors.md) — editable diagram sources, **26** SVG previews, and verified FK/logical connector audit.
11. [`docs/10-testing-and-demo.md`](docs/10-testing-and-demo.md), [`docs/11-implementation-plan.md`](docs/11-implementation-plan.md), [`docs/12-rubric-traceability.md`](docs/12-rubric-traceability.md), & [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md) — testing, roadmap, rubric coverage, and operations runbook.
