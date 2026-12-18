# iBanking Tuition Payment — Enterprise Clean Architecture & Event-Driven Platform

> **Status:** Complete Separated Enterprise Implementation — **Isolated iBanking Platform + External University System (`REST + Webhook` boundary)**, **Hexagonal Architecture & Rich DDD**, **Banking Debezium 50ms WAL CDC + Apache Kafka (`@confluentinc/kafka-javascript` / `librdkafka`)**, **MongoDB `rs0` CQRS Read Projection with Watermark Fallback**, **Kafbat UI**, **Separate iBanking Nginx (`:8080`) & University Admin Gateway (`:8090`)**, **Real-Time Kafka→SSE Updates**, and **Full Automated Test & Fault-Injection Suites**.

---

## Table of Contents

- [1. System Overview & Financial Invariants](#1-system-overview--financial-invariants)
  - [Bounded Contexts & Ownership](#bounded-contexts--ownership)
  - [Core Invariants](#core-invariants)
- [2. Architecture & Visual Diagrams](#2-architecture--visual-diagrams)
  - [2.1 UML Use Case Diagrams (Independent Systems)](#21-uml-use-case-diagrams-independent-systems)
  - [2.2 System Architecture](#22-system-architecture)
  - [2.3 Data Models & Bounded-Context ERDs](#23-data-models--bounded-context-erds)
  - [2.4 State Machines & Payment Sequences](#24-state-machines--payment-sequences)
- [3. Setup & Local Deployment](#3-setup--local-deployment)
  - [3.1 Prerequisites](#31-prerequisites)
  - [3.2 Environment Configuration](#32-environment-configuration)
  - [3.3 Start the Enterprise Stack](#33-start-the-enterprise-stack)
  - [3.4 Service Endpoints, Ports & Gateway Routes](#34-service-endpoints-ports--gateway-routes)
- [4. Seeded Accounts, Students & Tokens](#4-seeded-accounts-students--tokens)
- [5. User Manual](#5-user-manual)
  - [5.1 Customer Tuition Payment Walkthrough](#51-customer-tuition-payment-walkthrough)
  - [5.2 Admin Portals (`/admin.html` & University `:8090`)](#52-admin-portals-adminhtml--university-8090)
  - [5.3 Kafka, Debezium & Read-Model Operations](#53-kafka-debezium--read-model-operations)
- [6. Codebase Layout & Engineering Standards](#6-codebase-layout--engineering-standards)
- [7. Testing & Quality Gates](#7-testing--quality-gates)
- [8. Documentation Map & Reading Order](#8-documentation-map--reading-order)

---

## 1. System Overview & Financial Invariants

iBanking Tuition Payment is an enterprise-grade simulated tuition payment platform modeled on TDTU's iBanking specification and SOA engineering standards. Every financial state transition is owned strictly by its bounded context, enforced inside pure TypeScript domain aggregates: internal iBanking workflows synchronize asynchronously via transactional outboxes, PostgreSQL logical WAL CDC (Debezium), and Apache Kafka, while the external University system integrates purely over REST (`student` <-> `tuition` snapshot synchronization and `banking` <-> `tuition` settlement & callbacks).

### Bounded Contexts & Ownership

| System / Component            | Service & Port                                             | Authoritative Database                                                 | Primary Responsibilities                                                                                                                                                                                                                                                          |
| ----------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **iBanking Platform**         | `banking` (`:3101`) + Workers (`:3111`–`:3113`)            | `banking-db` (PostgreSQL 16) + `banking-read-mongo` (`rs0` Projection) | Customer authentication, wallet holds & double-entry ledger, encrypted `otp_outbox`, payment initiation/verification, RESTful partner tuition calls, email notifications, real-time Kafka→SSE notifications (`GET /api/v1/events/stream`), and CQRS history/status/timeline reads |
| **iBanking Edge & Web**       | `gateway` (`:8080`), `web` (`:3100`)                       | —                                                                      | Nginx reverse proxy (`X-Request-ID`, Banking routes only), Customer Payment Portal (`/`), and **iBanking Accounts Admin** (`/admin.html`)                                                                                                                                         |
| **University Tuition (Ext.)** | `tuition` (`:3102`)                                        | `tuition-db` (PostgreSQL 16)                                           | External system exposing partner REST lookup/confirmation/closure endpoints, idempotent `confirmation_operations`, settlement execution (`settlements`), and signed webhook callbacks (`/internal/v1/university/tuition-outcomes`)                                                |
| **University Student (Ext.)** | `student` (`:3103`)                                        | `student-db` (PostgreSQL 16)                                           | External student directory (`students`), bulk imports, and enrollment status/faculty management for University operators                                                                                                                                                          |
| **University Admin Portal**   | `university-gateway` (`:8090`), `university-web` (`:3104`) | —                                                                      | Dedicated University reverse proxy (`/tuition-admin/*`, `/student-admin/*`, `/`) and standalone React **University Admin Console** completely separated from iBanking Nginx                                                                                                       |

### Core Invariants

- **`INV-001` (Wallet Coverage)**: Payer posted balances are non-negative integers (`bigint` VND), and active holds remain covered until explicit ledger capture or release.
- **`INV-002` (Single Settlement)**: At most one successful settlement per canonical tuition obligation (`tuition.obligations` + `tuition.settlements` row locks and version fencing).
- **`INV-003` (Double-Entry Ledger)**: Exactly one balanced double-entry debit/credit ledger posting per successful payment.
- **`INV-006` (Single-Use OTP)**: Verification codes are single-use, capped at a 5-minute TTL (`300s`), rate-limited, and encrypted at rest inside `bank.otp_outbox`.
- **Snapshot Immutability**: Historical payment receipts in MongoDB (`payment_history_cases`) retain point-in-time student and tuition metadata even if a student's name or faculty is updated later.

---

## 2. Architecture & Visual Diagrams

All **13** SVG diagrams in [`docs/diagrams/previews/`](docs/diagrams/previews/README.md) (strictly **Use Cases**, **Architecture**, **ERDs**, **State**, and **Sequence**) are generated reproducibly via `pnpm diagrams:build` and validated against live PostgreSQL migrations and MongoDB schemas via `pnpm diagrams:validate` ([ERD connector report](docs/diagrams/erd-connectors.md)).

### 2.1 UML Use Case Diagrams (Independent Systems)

#### iBanking System Use Cases

![iBanking System Use Cases](docs/diagrams/previews/01a-ibanking-use-case.svg)

#### University System Use Cases (Tuition Management & Student Management)

![University System Use Cases](docs/diagrams/previews/01b-university-use-case.svg)

---

### 2.2 System Architecture

![System Architecture](docs/diagrams/previews/03-architecture.svg)

---

### 2.3 Data Models & Bounded-Context ERDs

Generated from [`docs/diagrams/02-erd.dbml`](docs/diagrams/02-erd.dbml) and [`docs/diagrams/02-mongodb-model.json`](docs/diagrams/02-mongodb-model.json), validated against all PostgreSQL migrations and `MongoReadService` via `pnpm diagrams:validate`, with exact column-port connector attachments checked in [`docs/diagrams/erd-connectors.md`](docs/diagrams/erd-connectors.md):

- **Three Logical Business ERDs** focused on core business entities and physical foreign keys (`banking-db`, `tuition-db`, `student-db`).
- **Cross-Context Logical References** proving zero cross-database foreign keys across service boundaries.
- **Physical Database Schema Appendix** covering all **47** PostgreSQL tables (business core, Banking Debezium CDC insert-only outbox & heartbeat tables, worker queues/redrives, idempotency, OTP issuance hydration log, durable verification evidence, watermarks, quarantine) plus ephemeral Redis `7.4` OTP & rate-limit state (`banking-cache`).
- **MongoDB Consolidated Document Model** documenting all **7** collections in `banking_read` (`rs0`).

#### Banking Logical ERD (`banking-db`)

![Banking Logical ERD](docs/diagrams/previews/02-banking-erd.svg)

#### Tuition Management Logical ERD (`tuition-db`)

![Tuition Logical ERD](docs/diagrams/previews/02-university-erd.svg)

#### Student Management Logical ERD (`student-db`)

![Student Management Logical ERD](docs/diagrams/previews/02-student-erd.svg)

#### Cross-Context Logical References

![Cross-Context Logical References](docs/diagrams/previews/02-cross-context-erd.svg)

#### Physical Database Schema Appendix (All 46 Tables)

![Physical Database Schema Appendix](docs/diagrams/previews/02-physical-erd.svg)

#### MongoDB Consolidated CQRS Document Model (`banking_read` · `rs0`)

![MongoDB Read Model](docs/diagrams/previews/02-mongodb-read-model.svg)

---

### 2.4 State Machines & Payment Sequences

#### Banking Payment & Hold Lifecycle

![Banking Payment States](docs/diagrams/previews/05-payment-state.svg)

#### Tuition Confirmation & Settlement States

![Tuition Operation States](docs/diagrams/previews/10-university-state.svg)

#### End-to-End Payment Sequence

![End-to-End Payment Sequence](docs/diagrams/previews/06-payment-sequence.svg)

#### Critical Failures & Recovery Sequence

![Critical Failures Sequence](docs/diagrams/previews/15-failure-sequence.svg)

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

| Variable Group        | Default Values                                                                                                                                                                                                                                                                | Purpose                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Ports**             | `GATEWAY_PORT=8080`, `ADMIN_GATEWAY_PORT=8081`, `UNIVERSITY_ADMIN_PORT=8090`, `WEB_PORT=3100`, `UNIVERSITY_WEB_PORT=3104`, `TUITION_PORT=3102`, `STUDENT_PORT=3103`, `KAFKA_EXTERNAL_PORT=19092`, `MONGO_READ_EXTERNAL_PORT=27017`                                            | Host port bindings for separated customer/admin gateways, microservices, brokers, and UIs |
| **Databases & Cache** | Isolated logical PostgreSQL DBs (`account_db`, `payment_db`, `verification_db`, `ledger_db`, `notification_db`, `reconciliation_db`) + `tuition_db`, `student_db`, MongoDB `banking_read`, Redis `7.4` (`banking-cache`, ephemeral `save ""` / `appendonly no`, `noeviction`) | Per-service credentials/schemas (Prisma ORM), MongoDB replica set, and ACL-isolated Redis |
| **Auth & Security**   | `ADMIN_API_TOKEN`, `INTERNAL_GRPC_TOKEN`, `BANK_PARTNER_TOKEN`, `TUITION_CALLBACK_TOKEN`, `BANKING_JWT_SECRET`, `OTP_HMAC_KEY`                                                                                                                                                | Bearer/gRPC/HMAC tokens (local dev placeholders)                                          |
| **Kafka & Workers**   | `SETTLEMENT_TRANSPORT_MODE=kafka`, `EMAIL_TRANSPORT_MODE=kafka`, `READ_MODEL_MODE=read_with_watermark_fallback`, `EMAIL_RETRY_15S_MS=15000`, `EMAIL_RETRY_60S_MS=60000`                                                                                                       | Leader-locked outbox relays, retry delays, and CQRS watermark routing                     |

### 3.3 Start the Enterprise Stack

```powershell
# 1. Install workspace dependencies
pnpm install --frozen-lockfile

# 2. Build and start all microservices + dependencies (waits for healthchecks + init jobs)
docker compose -f compose.microservices.yaml up -d --build --wait

# 3. Seed demo customer, students, and tuition obligation (idempotent)
pnpm seed:local
```

> **Note:** On startup, `kafka-init` creates all Banking Kafka and Debezium topics before services boot, each microservice applies its SQL migrations, and `debezium-init` registers all 5 Banking Debezium WAL CDC connectors (`pgoutput` + `EventRouter` + `debezium_heartbeat`) in `RUNNING` state. University (`tuition-db`, `student-db`) remains strictly REST/Webhook with zero Debezium.
>
> To stop the stack while keeping database volumes: `docker compose -f compose.microservices.yaml down`. To wipe volumes and start fresh: `docker compose -f compose.microservices.yaml down -v`.

### 3.4 Service Endpoints, Ports & Gateway Routes

#### Host-Exposed Services (`compose.microservices.yaml`)

| Service                      | Host URL / Address      | Notes                                                                                                          |
| ---------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Customer Public Gateway**  | `http://127.0.0.1:8080` | Public iBanking entry point (`/` Customer Web UI, `/api/v1/auth/*`, `/api/v1/payments*`, SSE)                  |
| **Internal Admin Gateway**   | `http://127.0.0.1:8081` | Internal-only operator entry point (`/admin.html`, `/api/admin/*`, `/api/v1/reconciliation/*`)                 |
| **University Admin Gateway** | `http://127.0.0.1:8090` | Separated University Admin entry point (`/` University Console, `/tuition-admin/`, `/student-admin/`)          |
| **Mailpit Web UI**           | `http://127.0.0.1:8025` | Inspect OTP emails and payment receipts                                                                        |
| **Account Service API**      | `http://127.0.0.1:3105` | Direct Account Service HTTP + internal gRPC (`:50051`)                                                         |
| **Payment Service API**      | `http://127.0.0.1:3101` | Direct Payment Service HTTP + internal gRPC (`:50053`)                                                         |
| **History Projection API**   | `http://127.0.0.1:3106` | Direct CQRS MongoDB Query & SSE service                                                                        |
| **Reconciliation API**       | `http://127.0.0.1:3107` | Five-way distributed reconciliation & quarantine service                                                       |
| **Tuition API**              | `http://127.0.0.1:3102` | External University Tuition REST service                                                                       |
| **MongoDB `rs0`**            | `127.0.0.1:27017`       | Single-node `rs0` replica set for `banking_read`                                                               |
| **Redis `7.4` Cache**        | `127.0.0.1:6379`        | Ephemeral ACL-isolated OTP challenge & rate-limit store (`banking-cache`, `noeviction`, zero disk persistence) |

#### iBanking Nginx Gateway Routing ([`docker/gateway/nginx.conf`](docker/gateway/nginx.conf))

| Listener | Path Prefix                                     | Upstream Target                    | Purpose                                                                     |
| -------- | ----------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| `:8080`  | `/api/v1/events/stream`                         | `history-projection-service:3106`  | Authenticated unbuffered SSE stream (`gzip off`, `3600s` read/send timeout) |
| `:8080`  | `GET /api/v1/payments*`                         | `history-projection-service:3106`  | CQRS payment history, status, and timeline queries                          |
| `:8080`  | `POST /api/v1/payments*`                        | `payment-service:3101`             | Payment initiation, OTP reissue, OTP verification, and tuition lookup       |
| `:8080`  | `/api/v1/auth/`, `/api/v1/me`, `/api/v1/wallet` | `account-service:3105`             | Customer authentication and wallet balances                                 |
| `:8081`  | `/admin.html`, `/api/admin/`                    | `web:3100`, `account-service:3105` | Internal Customer Account Admin Console                                     |
| `:8081`  | `/api/v1/reconciliation/`                       | `reconciliation-service:3107`      | Internal Reconciliation, Audit & Discrepancy control plane                  |

#### Internal Partner Webhook Gateway (`docker/partner-gateway/default.conf.template`, no host port)

- `partner-gateway` is a separate `nginx:1.27-alpine` instance bridging `partner-ingress` (`internal: true`) -> `partner-backend` (`internal: true`) strictly for University → Banking webhooks (`POST /internal/v1/university/tuition-outcomes` -> `payment-service:3101`).
- Enforces Bearer token validation (`TUITION_CALLBACK_TOKEN`), `POST` + `application/json` checks (`405`/`415`), `limit_req` (`PARTNER_GATEWAY_RATE_LIMIT`, `PARTNER_GATEWAY_BURST`, returning `429` + `Retry-After: 1`), `limit_conn`, private CIDR restrictions, `64k` max body size, and `404` on all other routes (loopback-only `127.0.0.1:8089/health/ready`).
- `tuition` is isolated on `[partner, partner-ingress]` with zero shared networks with `payment-service` (blocking direct `payment-service` bypass), while `tuition-egress` preserves Banking → University outbound `http://tuition:3102` REST calls unchanged.

---

## 4. Seeded Accounts, Students & Tokens

Running `pnpm seed:local` ([`scripts/seed-local.mjs`](scripts/seed-local.mjs)) safely inserts idempotent development fixtures without overwriting existing rows:

| Entity                                          | Identifier / Username       | Password / Token                             | Initial State                                                                                     |
| ----------------------------------------------- | --------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Demo Payer** (`banking-db`)                   | `demo`                      | `local-tuition-demo`                         | `Demo Payer`, email `payer@example.test`, posted balance **`1,000,000 VND`**                      |
| **Student 1** (`student-db` & `tuition-db`)     | `DEMO001`                   | —                                            | `Demo Student`, `Software Engineering`, `ACTIVE`, **`800,000 VND` OPEN** tuition obligation       |
| **Student 2** (`student-db` & `tuition-db`)     | `DEMO002`                   | —                                            | `Student Without Tuition`, `Information Systems`, `ACTIVE`, **no tuition obligation**             |
| **Admin Portals** (`:8081/admin.html`, `:8090`) | `Authorization: Bearer ...` | `dev_admin_api_token_for_local_compose_only` | Access to Banking Accounts (`:8081/admin.html`) and University Admin (`:8090`, `ADMIN_API_TOKEN`) |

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
   - Search Payment details by payment ID, invoice ID, MSSV, or the saved beneficiary name. Use Student profile search for projected current names or faculty. MSSV and status filters are available for either search.
   - Payment PostgreSQL supplies the posted history and status. MongoDB supplies enrichment when its Payment coverage is verified. Profile search can be temporarily unavailable while the financial history remains available.

### 5.2 Admin Portals (`/admin.html` & University `:8090`)

Admin responsibilities are cleanly isolated across two separate consoles:

- **iBanking Accounts Admin (`http://localhost:8081/admin.html`)**: Authenticate with `ADMIN_API_TOKEN` (`dev_admin_api_token_for_local_compose_only`) to create iBanking customer accounts or top up balances via `/api/admin/v1/accounts`. No University routes exist on `:8081`.
- **University Admin Console (`http://localhost:8090`)**: Separate portal behind `university-gateway` for managing University students (`/student-admin/students*`) and issuing/inspecting tuition obligations (`/tuition-admin/obligations`, `/tuition-admin/students/:mssv/obligation`). Historical payments stored in iBanking retain their point-in-time student name captured at payment initiation.

### 5.3 Kafka, Debezium & Read-Model Operations

- **Kafbat UI (`http://localhost:8085`)**: Inspect all **10** Banking Kafka topics (`banking.payment.events.v1`, `banking.customer.events.v1`, `banking.settlement.signals.v1`, `banking.email.requests.v1`, `banking.email.retry.15s.v1`, `banking.email.retry.60s.v1`, `banking.email.dlq.v1`, `banking.email.events.v1`, `banking.projector.dlq.v1`, `__debezium-heartbeat.ibanking`), monitor active consumer groups (`banking-settlement-worker`, `banking-notification-worker`, `banking-projector`, per-instance `banking-sse-<instanceId>-v1`), and inspect dead-lettered messages in `.dlq.v1` topics.
- **Debezium Connectors (`http://localhost:8083/connectors`)**: Verify `banking-outbox-connector` is `RUNNING` (University DBs run zero Debezium connectors).
- **Rebuild MongoDB Read Model**: Pause the projection writers, rebuild from the Banking owners, and resume the existing Kafka consumer group. See the [rebuild procedure](docs/13-operations-runbook.md#mongodb-projection-rebuild-opsrebuild-read-model).
- **Runbook**: See [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md) for stalled-work recovery, DLQ inspection, and reconciliation procedures.

---

## 6. Codebase Layout & Engineering Standards

```text
f:/Desktop/iBanking/
├── apps/
│   ├── banking/              # Banking REST API (:3101) + settlement, notification & projector workers (:3111-3113)
│   ├── tuition/              # External University Tuition REST API (:3102) + WorkRunner
│   ├── student-management/   # External University Student Management REST API (:3103)
│   ├── web/                  # iBanking React 19 + Vite Customer Portal (/) & Banking Accounts Admin (/admin.html)
│   └── university-web/       # Standalone University React 19 + Vite Admin Console (:3104 -> :8090)
├── packages/
│   ├── contracts/            # Shared Zod schemas, wire DTOs, event envelopes & timestamps
│   └── runtime/              # Config, Postgres pool, KafkaJS-compat (@confluentinc/kafka-javascript), WorkRunner, guards
├── debezium/                 # Banking Debezium outbox connector (50ms poll) + init-kafka-and-connect.mjs
├── gateway/                  # iBanking Nginx reverse proxy (default.conf.template, :8080)
├── university-gateway/       # University Nginx reverse proxy (default.conf.template, :8090)
├── scripts/                  # seed-local.mjs idempotent fixture seeder
├── tests/                    # Vitest architecture fitness, Compose integration, settlement, operations & Playwright E2E
├── tools/diagrams/           # Reproducible PlantUML, Graphviz DBML & Mermaid generators + validators
└── docs/                     # SRS, ADRs (0002-0008), OpenAPI specs, operations runbook & 13 SVG diagrams
```

- **Hexagonal Architecture & Rich DDD**: Pure TypeScript domain entities/value objects (`Payment`, `Money`, `CustomerWallet`, `TuitionObligation`, `ConfirmationOperation`, `Student`) enforce invariants via private constructors and factory methods (`create`, `reconstitute`) with zero NestJS/ORM imports.
- **CQRS with Watermark Consistency**: Core history pages and current payment status come from Payment PostgreSQL. MongoDB enrichment requires a matching Payment watermark and a stable projection generation. The history router checks projected rows against the owner page.
- **Post-Commit Multi-Instance SSE (`EventsModule`)**: `SseKafkaConsumerRunner` tails `banking.{payment,customer,email}.events.v1` using an instance-unique Kafka group (`banking-sse-<instanceId>-v1`) and refreshes connected local clients from authoritative PostgreSQL state with monotonic `payer_seq` deduplication and `Last-Event-ID` catch-up (`SSE_ENABLED`, `SSE_HEARTBEAT_MS`, `SSE_MAX_CONNECTIONS_PER_PAYER`, `SSE_MAX_TOTAL_CONNECTIONS`, `SSE_CATCHUP_LIMIT`).
- **Native Kafka Client**: All producers and consumers use `@confluentinc/kafka-javascript` (`librdkafka`) with `metadataMaxAge: 5_000` to eliminate cold-boot topic discovery stalls.

---

## 7. Testing & Quality Gates

All static, unit, integration, fault-injection, and browser E2E suites:

| Command                  | Scope                                                                                                              | Latest Verified Result                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `pnpm format:check`      | Prettier style check across `*.{ts,tsx,json,md}`                                                                   | Passed                                                       |
| `pnpm lint`              | ESLint across all workspaces                                                                                       | Passed (`0` errors)                                          |
| `pnpm diagrams:validate` | SQL migration parity, MongoDB model parity & ERD SVG port geometry across all **13** previews                      | Passed                                                       |
| `pnpm typecheck`         | TypeScript strict typecheck across services & web                                                                  | Passed (`0` errors)                                          |
| `pnpm build`             | Prisma client generation + isolated `tsc -b` builds + Vite bundle                                                  | Passed                                                       |
| `pnpm test:unit`         | Vitest unit, architecture fitness, SSE & RTL UI specs                                                              | **89** files / **284** tests passed                          |
| `pnpm test:legacy`       | Node test runner domain & config specs                                                                             | **15/15** passed                                             |
| `pnpm test:integration`  | Live 18-container Compose stack (gateway split, Banking CDC & heartbeat LSN, MongoDB `rs0`, `write-fallback`, DLQ) | **15/15** passed                                             |
| `pnpm test:sse`          | Live Nginx + Kafka SSE push, isolation, concurrent multi-tab, multi-instance, catchup, fault & latency benchmark   | **7/7** passed (`28.09ms` min, `33.81ms` avg, `46.05ms` p95) |
| `pnpm test:settlement`   | Disposable fault harness concurrency & race tests (`ibanking-phase7`)                                              | **18/18** passed                                             |
| `pnpm test:operations`   | Disposable fault harness crash/callback recovery tests                                                             | **4/4** passed                                               |
| `pnpm test:e2e`          | Headless Playwright full payment, timeline, zero-polling & live cross-tab SSE flow                                 | **1/1** passed                                               |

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
10. [`docs/diagrams/README.md`](docs/diagrams/README.md), [`docs/diagrams/previews/README.md`](docs/diagrams/previews/README.md), & [`docs/diagrams/erd-connectors.md`](docs/diagrams/erd-connectors.md) — editable diagram sources, **13** SVG previews, and verified FK/logical connector audit.
11. [`docs/10-testing-and-demo.md`](docs/10-testing-and-demo.md), [`docs/11-implementation-plan.md`](docs/11-implementation-plan.md), [`docs/12-rubric-traceability.md`](docs/12-rubric-traceability.md), & [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md) — testing, roadmap, rubric coverage, and operations runbook.
