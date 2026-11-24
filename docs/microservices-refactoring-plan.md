# iBanking Microservices Decomposition & Production-Grade Architecture Plan

> **Executive Status:** Comprehensive Architectural Review & Production-Grade Refactoring Blueprint (Refined Revision 2.0).  
> **Target Scope:** Autonomous decomposition of the iBanking Platform into 7 independently deployable microservices with isolated databases, gRPC synchronous communication, Kafka asynchronous event-driven outbox CDC, and a crash-safe distributed hold-first settlement saga.  
> **Preserved Boundaries:** Student Management (`apps/student-management`) and University Tuition (`apps/tuition`) remain 100% functionally unchanged. External University REST APIs and webhook boundaries are strictly preserved.

---

## Table of Contents

1. [Executive Summary & Architectural Decisions](#1-executive-summary--architectural-decisions)
2. [Current Architecture & Dependency Audit](#2-current-architecture--dependency-audit)
   - [2.1 Monolithic Banking Structure & Worker Topology](#21-monolithic-banking-structure--worker-topology)
   - [2.2 Shared Database Schema (`banking-db`) & Cross-Context Coupling](#22-shared-database-schema-banking-db--cross-context-coupling)
   - [2.3 Audit of Monolithic Transaction Couplings](#23-audit-of-monolithic-transaction-couplings)
   - [2.4 Critical Defect: Cross-Network Database Transactions](#24-critical-defect-cross-network-database-transactions)
3. [Target Service Boundaries & Invariant Ownership](#3-target-service-boundaries--invariant-ownership)
   - [3.1 Decomposed Service Matrix](#31-decomposed-service-matrix)
   - [3.2 Authentication & Identity Placement Evaluation](#32-authentication--identity-placement-evaluation)
   - [3.3 Invariant Ownership Matrix (`INV-001` through `INV-008`)](#33-invariant-ownership-matrix-inv-001-through-inv-008)
   - [3.4 Obligation Guard Placement & Rationale](#34-obligation-guard-placement--rationale)
4. [Source Code, Table & Capability Mapping](#4-source-code-table--capability-mapping)
5. [Database Ownership, DDL Specifications & Migration Strategy](#5-database-ownership-ddl-specifications--migration-strategy)
   - [5.1 Database-per-Service Topology](#51-database-per-service-topology)
   - [5.2 Target Database Schemas & DDL Specifications](#52-target-database-schemas--ddl-specifications)
   - [5.3 Drain-First Cutover & Data Migration Protocol](#53-drain-first-cutover--data-migration-protocol)
6. [Internal Communication Contracts & Event Ordering](#6-internal-communication-contracts--event-ordering)
   - [6.1 gRPC Service Definitions (Protobuf v3)](#61-grpc-service-definitions-protobuf-v3)
   - [6.2 Kafka Event Topology & Partitioning Strategy](#62-kafka-event-topology--partitioning-strategy)
   - [6.3 Debezium Multi-Connector CDC Configuration](#63-debezium-multi-connector-cdc-configuration)
   - [6.4 Resolution of Global Payer Sequence & Watermark Assumptions](#64-resolution-of-global-payer-sequence--watermark-assumptions)
   - [6.5 Transactional Inbox & Consumer Deduplication](#65-transactional-inbox--consumer-deduplication)
7. [Durable Saga Orchestration & Revised Workflows](#7-durable-saga-orchestration--revised-workflows)
   - [7.1 In-Process Saga Orchestration Engine Design](#71-in-process-saga-orchestration-engine-design)
   - [7.2 Workflow 1: Payment Initiation & OTP Challenge](#72-workflow-1-payment-initiation--otp-challenge)
   - [7.3 Workflow 2: OTP Authorization & Revalidation Enqueue](#73-workflow-2-otp-authorization--revalidation-enqueue)
   - [7.4 Workflow 3: Revalidation & Non-Blocking Distributed Hold Placement](#74-workflow-3-revalidation--non-blocking-distributed-hold-placement)
   - [7.5 Workflow 4: University Resolution & Account-First Capture Saga](#75-workflow-4-university-resolution--account-first-capture-saga)
   - [7.6 Workflow 5: Terminal Rejection / Closure & Hold Release](#76-workflow-5-terminal-rejection--closure--hold-release)
   - [7.7 Invariant Preservation Proofs (`INV-001`, `INV-002`, `INV-003`, `INV-006`)](#77-invariant-preservation-proofs-inv-001-inv-002-inv-003-inv-006)
8. [Financial Consistency & Ledger Architecture](#8-financial-consistency--ledger-architecture)
   - [8.1 Evaluation of Ledger-First vs. Account-First Capture](#81-evaluation-of-ledger-first-vs-account-first-capture)
   - [8.2 Consistency Model: Balance Capture vs. Accounting Lag](#82-consistency-model-balance-capture-vs-accounting-lag)
   - [8.3 Proof of At-Most-Once Financial Effects & Eventual Completion](#83-proof-of-at-most-once-financial-effects--eventual-completion)
9. [Distributed Failure Scenarios, Concurrency & Recovery](#9-distributed-failure-scenarios-concurrency--recovery)
   - [9.1 Failure Scenario Matrix (`DF-01` through `DF-12`)](#91-failure-scenario-matrix-df-01-through-df-12)
   - [9.2 Ambiguous Network Timeouts & Intent Verification](#92-ambiguous-network-timeouts--intent-verification)
   - [9.3 Concurrency Control Races (`TC-CON-01` & `TC-CON-02`)](#93-concurrency-control-races-tc-con-01--tc-con-02)
   - [9.4 Five-Way Cross-Boundary Distributed Reconciliation](#94-five-way-cross-boundary-distributed-reconciliation)
10. [API Compatibility, Edge Gateway & Read Fallback](#10-api-compatibility-edge-gateway--read-fallback)
    - [10.1 Nginx Edge Gateway Configuration](#101-nginx-edge-gateway-configuration)
    - [10.2 CQRS Read-Your-Writes Guarantees & gRPC Fallback](#102-cqrs-read-your-writes-guarantees--grpc-fallback)
    - [10.3 Real-Time SSE Stream Architecture](#103-real-time-sse-stream-architecture)
11. [Infrastructure, Docker Compose & Deployment Architecture](#11-infrastructure-docker-compose--deployment-architecture)
12. [Incremental Implementation Roadmap & Risk Mitigation](#12-incremental-implementation-roadmap--risk-mitigation)
13. [Architecture Acceptance Criteria & Testing Strategy](#13-architecture-acceptance-criteria--testing-strategy)
14. [Required Documentation & ADR Updates](#14-required-documentation--adr-updates)

---

## 1. Executive Summary & Architectural Decisions

The current iBanking repository implements a modular monolith in `apps/banking` with internal Hexagonal Architecture, code-level CQRS, and separate worker entrypoints (`main.settlement-worker.ts`, `main.notification-worker.ts`, `main.projector.ts`). However, all Banking capabilities share a **single PostgreSQL database (`banking-db`)**, a **single transactional outbox table (`outbox_events`)**, and **cross-cutting ACID transactions** spanning customer balances, payments, OTP challenges, holds, journals, and outbox queues.

This blueprint establishes the production-grade architectural specification to decompose `apps/banking` into **7 autonomous microservices** with strict database-per-service isolation, zero shared runtime state, gRPC synchronous communication, Kafka asynchronous CDC event streams, and an in-process, lease-fenced Saga orchestrator within `payment-service`.

### Core Architectural Decisions Summary (ADR-0009)

1. **Service Decomposition (7 Autonomous Services)**:
   - **`account-service`** (`apps/account-service`): Customer accounts, wallet balances, fund reservations, administrative balance adjustments, and customer authentication.
   - **`payment-service`** (`apps/payment-service`): Core payment aggregate lifecycle, obligation guards, settlement saga orchestrator, and University REST integration.
   - **`verification-service`** (`apps/verification-service`): OTP challenge lifecycle, cryptographic HMAC-SHA256 fingerprint verification, rate limiting, and challenge state.
   - **`ledger-service`** (`apps/ledger-service`): Immutable double-entry general ledger (`journals`, `journal_entries`), balancing constraints, and chart of accounts.
   - **`notification-service`** (`apps/notification-service`): SMTP delivery worker, tiered retry topics (`15s`, `60s`), and delivery deduplication (`email_deliveries`).
   - **`history-projection-service`** (`apps/history-projection-service`): CQRS read store (MongoDB `rs0`), SSE event broker (`/api/v1/events/stream`), and read-your-writes gRPC fallback router.
   - **`reconciliation-service`** (`apps/reconciliation-service`): University terminal export cursor pagination, multi-service drift detection, quarantine manager, and operator re-drive hook.

2. **Authentication Co-location in Account Service**:
   - Customer authentication (`LoginHandler`, `JwtAuthenticationAdapter`) remains inside `account-service`. In this financial architecture, a customer identity is inseparable from their primary wallet account. Standalone Auth extraction introduces unnecessary 3-way distributed transaction overhead during customer registration without architectural benefit, as access tokens are verified statelessly by the Nginx Gateway and downstream service guards via RSA/HMAC signature verification.

3. **In-Process Orchestration-Based Saga (No External Engine)**:
   - Orchestration is owned entirely by `payment-service` using an internal durable state machine backed by `payment_sagas` and `payment_saga_steps` in `payment-db`.
   - External frameworks (Temporal, Camunda, MassTransit) are explicitly rejected: the repository already possesses a battle-tested `work-runner.ts` engine with lease fencing (`claim_token`, `lease_until`), exponential backoff, and idempotency guarantees. Elevating this engine into a dedicated Saga orchestrator avoids adding complex operational dependencies while preserving strict TypeScript and PostgreSQL ownership.

4. **Zero Cross-Network Database Transactions**:
   - **Strict prohibition**: No database connection, lock, or transaction may be held open across gRPC, HTTP, or network boundaries.
   - The hold-placement workflow is decoupled: the obligation guard is claimed in a local ACID transaction in `payment-db`, followed by a non-blocking gRPC call to `account-service`, followed by a local commit of the reservation outcome.

5. **Account-First Capture Model**:
   - Re-evaluating the capture order: Balance capture, reservation finalization, and an immutable financial audit operation are committed atomically within `account-db` first, followed by idempotent double-entry recording in `ledger-db`.
   - Strong consistency is enforced on the customer's wallet balance (`INV-001`), while eventual consistency with guaranteed forward recovery is maintained with the general ledger (`INV-003`).

6. **Preservation of External System Boundaries**:
   - `student-management` and `tuition` remain 100% functionally unchanged. External University REST APIs (`GET /v1/students/:mssv/tuition`, `POST /v1/tuition-confirmations`, `POST /v1/tuition-inquiries`) and signed webhooks (`POST /internal/v1/university/tuition-outcomes`) are strictly preserved.

---

## 2. Current Architecture & Dependency Audit

### 2.1 Monolithic Banking Structure & Worker Topology

Currently, `apps/banking/src` consists of 5 internal modules sharing runtime infrastructure:

```
apps/banking/src/
├── customers/          # Auth, Profile, Customer Accounts, Admin CRUD
├── payments/           # Initiation, OTP verification, Settlement, Outbox, CQRS Read DAOs
├── tuition-lookup/     # External University REST lookup adapter
├── events/             # SSE Broker, Kafka SSE consumer, Catchup DAO
├── durability/         # Admin inspection API across 10 datasets, fault barriers
├── database/           # Prisma, Postgres pool, Outbox event writer, Mongo read client
└── workers/            # Settlement, Notification, Projector worker modules
```

While deployed as separate Docker containers (`banking`, `banking-settlement-worker`, `banking-notification-worker`, `banking-projector`), all containers run the exact same codebase built from `apps/banking/Dockerfile`, pointing to the single PostgreSQL database `banking-db`.

### 2.2 Shared Database Schema (`banking-db`) & Cross-Context Coupling

The single `banking-db` PostgreSQL instance contains **19 tables**. The diagram below illustrates the direct relational couplings that violate bounded context isolation:

```mermaid
erDiagram
    customers ||--o{ accounts : "owns"
    accounts ||--o{ payments : "debited_by"
    accounts ||--o{ journal_entries : "posted_to"
    payments ||--o{ otp_challenges : "challenged_by"
    payments ||--o{ outbox : "scheduled_by"
    payments ||--o{ obligation_guards : "guarded_by"
    payments ||--o{ holds : "reserved_by"
    payments ||--o{ journals : "posted_by"
    journals ||--|{ journal_entries : "contains"
    payments ||--o{ university_inbox : "confirmed_by"
    payments ||--o{ email_deliveries : "notified_by"
    customers ||--o{ operations : "idempotency_for"
    customers ||--o{ payer_watermarks : "watermark_for"
```

#### Key Architectural Couplings:

1. **Foreign Key `payments.account_id -> accounts.id`**: Tightly couples the payment aggregate's storage lifecycle to account records.
2. **Foreign Key `journal_entries.account_id -> accounts.id`**: Couples general ledger audit entries directly to wallet balance rows.
3. **Atomic Multi-Entity Commits**: Monolithic Unit of Work handlers mutate `payments`, `holds`, `accounts`, `journals`, and `outbox` inside single `BEGIN...COMMIT` blocks.
4. **Shared Monolithic Outbox**: A single `outbox` table multiplexes work items across `REVALIDATE`, `RESOLVE`, and `RECEIPT`.
5. **Shared CDC Event Stream & Sequence**: A single `outbox_events` table and Debezium replication slot stream domain events across payments, accounts, and notifications on a single global `payer_seq`.

### 2.3 Audit of Monolithic Transaction Couplings

The codebase currently relies on 4 monolithic Unit of Work implementations:

| Unit of Work                                                  | Tables Mutated in Single Transaction                                                                                   | Coupling Issues in Microservices                                                                                                                                         |
| :------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`PrismaPaymentInitiationUnitOfWork`**                       | `customers`, `accounts`, `payments`, `otp_challenges`, `operations`, `otp_outbox`, `outbox_events`, `payer_watermarks` | Locks customer row, reads account, writes payment and OTP challenge in one commit. In microservices, OTP generation and Payment initiation reside in different services. |
| **`PostgresPaymentAuthorizationUnitOfWork`**                  | `customers`, `otp_challenges`, `payments`, `operations`, `outbox`, `outbox_events`                                     | Consumes OTP challenge and transitions payment to `PROCESSING` in one commit.                                                                                            |
| **`PostgresPaymentSettlementUnitOfWork.withHoldTransaction`** | `payments`, `obligation_guards`, `accounts`, `holds`, `outbox`, `outbox_events`                                        | Claims obligation guard, increments `reserved_vnd` on account, and inserts `holds` in one commit.                                                                        |
| **`PostgresPaymentSettlementUnitOfWork.finalize (Capture)`**  | `payments`, `holds`, `accounts`, `journals`, `journal_entries`, `outbox`, `outbox_events`                              | Decrements account balance, updates hold, inserts journal and balanced journal entries, and marks payment `SUCCEEDED` in one commit.                                     |

### 2.4 Critical Defect: Cross-Network Database Transactions

> [!CAUTION]
> **Anti-Pattern Identified in Naive Decomposition**:  
> In preliminary drafts, the hold-placement workflow attempted to open a transaction in `payment-db`, claim the `obligation_guard`, invoke `AccountService.ReserveFunds` via gRPC over the network, and then commit `payment-db`.  
> **This is strictly forbidden in distributed systems.** Holding a local database lock across an RPC call leads to:
>
> 1. Connection pool exhaustion in `payment-db` if `account-service` is slow.
> 2. Cascading lock blocking on `obligation_guards`.
> 3. Indeterminate local transaction state if the network connection breaks or the RPC times out.
>
> **Architecture Rule**: Every database transaction must be **strictly local** to a single service and database. Communication across services must happen **between** local transactions, coordinated by a durable Saga state machine.

---

## 3. Target Service Boundaries & Invariant Ownership

### 3.1 Decomposed Service Matrix

```mermaid
flowchart TB
    subgraph Edge["Edge Gateway (Nginx :8080)"]
        GW["API Gateway / Reverse Proxy"]
    end

    subgraph CoreServices["Autonomous Core Banking Services (gRPC + Kafka)"]
        ACC["Account Service<br><i>:50051 (gRPC) / account-db</i>"]
        VER["Verification Service<br><i>:50052 (gRPC) / verification-db</i>"]
        PAY["Payment Service<br><i>:3101 (HTTP) + :50053 (gRPC) / payment-db</i>"]
        LED["Ledger Service<br><i>:50054 (gRPC) / ledger-db</i>"]
    end

    subgraph AsyncServices["Asynchronous & Read Services (Kafka + Mongo)"]
        NOTIF["Notification Service<br><i>notification-db + SMTP</i>"]
        PROJ["History & Projection Service<br><i>banking-read-mongo rs0 + SSE</i>"]
        REC["Reconciliation Service<br><i>reconciliation-db</i>"]
    end

    subgraph External["External University System (:8090)"]
        UNIV["Tuition Management<br><i>tuition-db (:3102)</i>"]
        STUD["Student Management<br><i>student-db (:3103)</i>"]
    end

    GW -->|REST /api/v1/auth, /api/v1/wallet| ACC
    GW -->|REST /api/v1/payments| PAY
    GW -->|REST /api/v1/events/stream, history reads| PROJ

    PAY -->|gRPC GetWallet, ReserveFunds, Capture, Release| ACC
    PAY -->|gRPC CreateChallenge, VerifyChallenge| VER
    PAY -->|gRPC PostCaptureJournal| LED
    PAY -->|REST Lookup, Submit, Inquire| UNIV

    UNIV -->|Signed Webhook /internal/v1/university/tuition-outcomes| PAY

    PAY -.->|Debezium CDC Outbox| KAFKA[(Kafka Cluster)]
    ACC -.->|Debezium CDC Outbox| KAFKA
    LED -.->|Debezium CDC Outbox| KAFKA

    KAFKA --> NOTIF
    KAFKA --> PROJ
    REC -->|REST Terminal Export| UNIV
    REC -->|gRPC Reconcile| PAY
    REC -->|gRPC Drift Check| ACC
    REC -->|gRPC Drift Check| LED
```

### 3.2 Authentication & Identity Placement Evaluation

| Criterion                  | Separate Auth / Identity Service                                                                                          | Co-located inside Account Service (Recommended)                                                                                                                                       |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bounded Context**        | Splits Customer into credentials (`users`) and financial profile (`customers`).                                           | Single `Customer` aggregate owns identity, credentials, contact email, and primary wallet account.                                                                                    |
| **Transactional Boundary** | Customer provisioning requires a 2-phase distributed transaction or compensating saga between Auth and Account.           | Single local ACID transaction creates Customer and Account cleanly in `account-db`.                                                                                                   |
| **Runtime Latency**        | Additional network hop and container for bcrypt verification and token minting.                                           | Zero extra latency; authentication executes locally.                                                                                                                                  |
| **Security Architecture**  | Centralized IdP/OAuth2 server.                                                                                            | JWT tokens are signed using standard asymmetric keys (RS256/Ed25519) or shared secret; verified statelessly by Gateway and all services without hitting Auth.                         |
| **Architectural Verdict**  | **Over-engineering**: Introduces distributed transaction overhead during customer creation without architectural benefit. | **Recommended**: Keep Authentication inside `account-service` as an inbound presentation adapter. Expose standard JWT tokens for stateless validation across all downstream services. |

### 3.3 Invariant Ownership Matrix (`INV-001` through `INV-008`)

Every system invariant from `docs/01-srs.md` and `docs/02-business-rules-and-open-decisions.md` is strictly assigned to an authoritative service owner:

| Invariant     | Description                                    | Monolithic Owner                                  | Target Microservice Owner                                           | Technical Enforcement Mechanism                                                                                                                                                                                                                  |
| :------------ | :--------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`INV-001`** | Balances non-negative; active holds covered    | `banking-db` (`accounts`)                         | **`account-service`**                                               | Atomic conditional SQL: `UPDATE accounts SET reserved_vnd = reserved_vnd + $2 WHERE id = $1 AND posted_balance_vnd - reserved_vnd >= $2` + PostgreSQL Check Constraint `CHECK (reserved_vnd <= posted_balance_vnd AND posted_balance_vnd >= 0)`. |
| **`INV-002`** | At most one settlement per tuition debt        | `banking-db` (`obligation_guards`) & `tuition-db` | **`payment-service`** (client guard) & **`tuition`** (server guard) | `obligation_guards (obligation_id PRIMARY KEY)` in `payment-db` fences concurrent attempts. `settlements (obligation_id UNIQUE)` in `tuition-db` guarantees terminal finality.                                                                   |
| **`INV-003`** | Exactly one double-entry debit per payment     | `banking-db` (`journals`, `journal_entries`)      | **`ledger-service`**                                                | `journals (payment_id UNIQUE)` ensures strictly at-most-once journal posting. Trigger `verify_journal_balanced()` ensures sum of debits and credits equals zero.                                                                                 |
| **`INV-004`** | Single bank integration; isolated University   | Gateway / Monolith                                | **Edge Gateway & `payment-service`**                                | University contracts remain pure REST. Nginx network isolation prevents internal Banking services from directly addressing University DBs.                                                                                                       |
| **`INV-005`** | University confirmed outcome before settlement | Monolith Settlement Worker                        | **`payment-service`** (Saga Orchestrator)                           | Saga capture step executes **only** after receiving verified `ACCEPTED` webhook or inquiry evidence matching `request_fingerprint`.                                                                                                              |
| **`INV-006`** | OTP single-use, 5-min TTL, globally unique     | `banking-db` (`otp_challenges`)                   | **`verification-service`**                                          | `CHECK (expires_at <= created_at + interval '5 minutes')`. Atomic conditional update `UPDATE otp_challenges SET status = 'CONSUMED' WHERE id = $1 AND status = 'ACTIVE'`. Filtered UNIQUE index on active fingerprints.                          |
| **`INV-007`** | Idempotent API requests                        | `banking-db` (`operations`)                       | **`payment-service`** & **`account-service`**                       | Primary key `(payer_id, operation, key)` with payload fingerprint verification in service-local `operations` table.                                                                                                                              |
| **`INV-008`** | Audit trail & outbox durability                | `banking-db` (`outbox_events`)                    | **All Microservices**                                               | Transactional outbox table per database published via Debezium CDC into Kafka with at-least-once delivery.                                                                                                                                       |

### 3.4 Obligation Guard Placement & Rationale

**Architectural Question**: Should `obligation_guards` reside in `payment-service`, `tuition`, or a dedicated shared lock service?

**Decision & Proof**:

1. **University Owns the Terminal Invariant**: The University Tuition service is the canonical authority on tuition debt. It guarantees terminal settlement uniqueness via `settlements.obligation_id UNIQUE`.
2. **Payment Service Owns the Client Guard**: To prevent multiple payers (or concurrent submissions by the same payer) from locking up multiple wallet balances against the same obligation before contacting the University, `payment-service` must enforce in-flight mutual exclusion.
3. **Placement in `payment-db`**: The table `obligation_guards (obligation_id UUID PRIMARY KEY, payment_id UUID UNIQUE)` resides in `payment-db`.
   - When a payment begins revalidation, `payment-service` claims the guard in a local ACID transaction.
   - If another payment already holds the guard, the insert raises a `23505 Unique Violation`, immediately failing the competing payment (`GUARD_OCCUPIED`) before touching customer funds.
   - The guard is held throughout the in-flight lifecycle and released only when the payment reaches a terminal state (`SUCCEEDED`, `FAILED`, `EXPIRED`).

---

## 4. Source Code, Table & Capability Mapping

The table below maps every existing file, class, table, and route from `apps/banking` to its target microservice:

| Existing Monolithic File / Component                                                         | Target Service                 | New File Location                                                                    | Database Tables Touched                           |
| :------------------------------------------------------------------------------------------- | :----------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------ |
| `src/customers/domain/entities/customer-wallet.entity.ts`                                    | **Account Service**            | `apps/account-service/src/account/domain/entities/customer.entity.ts`                | `customers`, `accounts`, `fund_reservations`      |
| `src/customers/application/commands/login/`                                                  | **Account Service**            | `apps/account-service/src/auth/application/commands/login/`                          | `customers` (read)                                |
| `src/customers/application/commands/*-customer-account/`                                     | **Account Service**            | `apps/account-service/src/account/application/commands/`                             | `customers`, `accounts`                           |
| `src/customers/infrastructure/persistence/prisma-customer.dao.ts`                            | **Account Service**            | `apps/account-service/src/account/infrastructure/persistence/`                       | `accounts`, `customers`                           |
| `src/payments/domain/entities/payment.entity.ts`                                             | **Payment Service**            | `apps/payment-service/src/payment/domain/entities/payment.entity.ts`                 | `payments`                                        |
| `src/payments/application/commands/initiate-payment/`                                        | **Payment Service**            | `apps/payment-service/src/payment/application/commands/initiate-payment/`            | `payments`, `payment_operations`, `payment_sagas` |
| `src/payments/application/commands/verify-otp/`                                              | **Payment Service**            | `apps/payment-service/src/payment/application/commands/verify-otp/`                  | `payments`, `payment_sagas`                       |
| `src/payments/application/commands/revalidate-payment/`                                      | **Payment Service**            | `apps/payment-service/src/saga/application/steps/revalidate-step.handler.ts`         | `payments`, `obligation_guards`, `payment_sagas`  |
| `src/payments/application/commands/resolve-payment/`                                         | **Payment Service**            | `apps/payment-service/src/saga/application/steps/resolve-step.handler.ts`            | `payments`, `payment_sagas`, `university_inbox`   |
| `src/payments/application/commands/finalize-payment/`                                        | **Payment Service**            | `apps/payment-service/src/saga/application/steps/capture-step.handler.ts`            | `payments`, `payment_sagas`                       |
| `src/payments/domain/entities/otp-challenge.entity.ts`                                       | **Verification Service**       | `apps/verification-service/src/verification/domain/entities/otp-challenge.entity.ts` | `otp_challenges`                                  |
| `src/payments/infrastructure/persistence/repositories/postgres-otp-challenge.repository.ts`  | **Verification Service**       | `apps/verification-service/src/verification/infrastructure/persistence/`             | `otp_challenges`                                  |
| `src/payments/domain/entities/journal.entity.ts`                                             | **Ledger Service**             | `apps/ledger-service/src/ledger/domain/entities/journal.entity.ts`                   | `journals`, `journal_entries`, `ledger_accounts`  |
| `src/payments/infrastructure/persistence/repositories/postgres-ledger-posting.repository.ts` | **Ledger Service**             | `apps/ledger-service/src/ledger/infrastructure/persistence/`                         | `journals`, `journal_entries`                     |
| `src/payments/infrastructure/messaging/kafka/notification-worker.runner.ts`                  | **Notification Service**       | `apps/notification-service/src/notification/infrastructure/messaging/`               | `email_deliveries`                                |
| `src/payments/infrastructure/messaging/kafka/projector.runner.ts`                            | **History Projection Service** | `apps/history-projection-service/src/projection/infrastructure/`                     | MongoDB `payment_history_cases`                   |
| `src/events/infrastructure/sse-broker.service.ts`                                            | **History Projection Service** | `apps/history-projection-service/src/events/infrastructure/sse-broker.service.ts`    | In-memory SSE connections                         |
| `src/payments/application/commands/reconcile-terminals/`                                     | **Reconciliation Service**     | `apps/reconciliation-service/src/reconciliation/application/`                        | `reconciliation_pages`, `work_redrives`           |
| `src/durability/` (Inspection API)                                                           | **Payment Service**            | `apps/payment-service/src/durability/`                                               | Reads `payment-db` datasets                       |

---

## 5. Database Ownership, DDL Specifications & Migration Strategy

### 5.1 Database-per-Service Topology

#### Logical Isolation vs. Production Physical Separation

To balance operational simplicity during local development/demonstration with strict architectural isolation:

- **Local Development & Demonstration Topology**: A single PostgreSQL instance (`banking-db`, PostgreSQL 16 Alpine with `wal_level=logical`) hosts **six isolated logical databases**.
- **Independent Ownership & Credentials**: Each logical database is owned by an independent, unprivileged PostgreSQL role. Cross-database permissions are revoked (`REVOKE ALL ON DATABASE ... FROM PUBLIC`), preventing any service from querying another service's tables.
- **Production Independence via Configuration**: Each microservice receives its connection string via the standard `DATABASE_URL` environment variable. In production, each logical database can be provisioned on a dedicated, physically isolated PostgreSQL cluster (e.g., AWS RDS / Aurora) purely through configuration changes with zero code modifications.
- **Strict Boundaries**: Cross-service database access, cross-database queries/foreign keys, and cross-database 2PC transactions are **strictly prohibited**.
- **External Databases Unchanged**: MongoDB (`banking-read-mongo`) and the external University databases (`tuition-db`, `student-db`) remain completely independent and unchanged.

```
Logical Database     Owner Role / Credentials       Service Owner               Primary Entities
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
account_db           account_user / account_pass    Account Service             customers, accounts, fund_reservations, account_operations, account_outbox_events, consumer_inbox
payment_db           payment_user / payment_pass    Payment Service             payments, payment_sagas, payment_saga_steps, obligation_guards, payment_operations, university_inbox, settlement_quarantine, payment_outbox_events
verification_db       verification_user / verif_pass Verification Service        otp_challenges, otp_verifications, otp_outbox_events, consumer_inbox
ledger_db            ledger_user / ledger_pass      Ledger Service              journals, journal_entries, ledger_accounts, ledger_outbox_events, consumer_inbox
notification_db      notif_user / notif_pass        Notification Service        email_deliveries, consumer_inbox
reconciliation_db    rec_user / rec_pass            Reconciliation Service      reconciliation_pages, work_redrives, reconciliation_discrepancies
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
[External/Unchanged]
tuition-db (PG 16)   tuition_user                   Tuition Service             tuition_obligations, settlements, confirmation_work
student-db (PG 16)   student_user                   Student Service             students, student_snapshots
banking-read-mongo   (Mongo rs0)                    History Projection Service  payment_history_cases, payer_history_watermarks
```

#### Logical Database Provisioning Script (`docker/postgres/init-banking-logical-dbs.sh`)

When `banking-db` initializes, the entrypoint script executes:

```bash
#!/bin/bash
set -e

# Provision 6 isolated logical databases and restricted roles
for svc in account payment verification ledger notification reconciliation; do
  DB_NAME="${svc}_db"
  DB_USER="${svc}_user"
  DB_PASS="${svc}_password"

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
    CREATE USER $DB_USER WITH PASSWORD '$DB_PASS';
    CREATE DATABASE $DB_NAME OWNER $DB_USER;
    REVOKE ALL ON DATABASE $DB_NAME FROM PUBLIC;
    GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER;
EOSQL
done
```

### 5.2 Target Database Schemas & DDL Specifications

#### 1. `account-db` Schema (`apps/account-service/migrations/`)

```sql
CREATE TABLE customers (
  id uuid PRIMARY KEY,
  username text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  customer_id uuid UNIQUE NOT NULL REFERENCES customers(id),
  account_number text UNIQUE NOT NULL,
  posted_balance_vnd bigint NOT NULL CHECK (posted_balance_vnd >= 0),
  reserved_vnd bigint NOT NULL DEFAULT 0 CHECK (reserved_vnd >= 0),
  currency text NOT NULL DEFAULT 'VND',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT check_balance_coverage CHECK (reserved_vnd <= posted_balance_vnd)
);

CREATE TABLE fund_reservations (
  id uuid PRIMARY KEY,              -- Equals payment_id
  account_id uuid NOT NULL REFERENCES accounts(id),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  expires_at timestamptz NOT NULL   -- Automatic release boundary (15 mins)
);

CREATE TABLE account_operations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  payment_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('RESERVE', 'CAPTURE', 'RELEASE', 'CREDIT', 'DEBIT')),
  amount_vnd bigint NOT NULL,
  resulting_posted_vnd bigint NOT NULL,
  resulting_reserved_vnd bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id, payment_id, type)
);

CREATE TABLE account_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
```

#### 2. `payment-db` Schema (`apps/payment-service/migrations/`)

```sql
CREATE TABLE payments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL, -- Logical reference to account-service
  payer_id uuid NOT NULL,   -- Logical reference to customer
  obligation_id uuid NOT NULL,
  obligation_version text NOT NULL,
  mssv text,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  terms_version text NOT NULL,
  recipient_email text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED', 'FAILED', 'EXPIRED')),
  failure_code text,
  dispatch_permitted_at timestamptz,
  accept_until timestamptz,
  request_envelope text,
  request_fingerprint text,
  outcome_evidence jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz
);

CREATE TABLE obligation_guards (
  obligation_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE payment_sagas (
  id uuid PRIMARY KEY,              -- Equals payment_id
  current_step text NOT NULL,
  status text NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'COMPENSATING')),
  claim_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE payment_saga_steps (
  saga_id uuid NOT NULL REFERENCES payment_sagas(id),
  step_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'EXECUTED', 'COMPENSATED', 'FAILED')),
  result jsonb,
  executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (saga_id, step_name)
);

CREATE TABLE payment_operations (
  payer_id uuid NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  fingerprint bytea NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (payer_id, operation, key)
);

CREATE TABLE university_inbox (
  event_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  evidence jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE settlement_quarantine (
  digest text PRIMARY KEY,
  payment_id uuid NOT NULL,
  source text NOT NULL,
  reason text NOT NULL,
  event_id uuid,
  evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE payment_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL,
  payer_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  correlation_id uuid NOT NULL,
  causation_id uuid NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (aggregate_type, aggregate_id, aggregate_version, event_type)
);

CREATE TABLE consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
```

#### 3. `verification-db` Schema (`apps/verification-service/migrations/`)

```sql
CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY,
  payment_id uuid UNIQUE NOT NULL,
  payer_id uuid NOT NULL,
  fingerprint bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'LOCKED', 'EXPIRED')),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);

CREATE UNIQUE INDEX otp_active_code ON otp_challenges (fingerprint) WHERE status = 'ACTIVE';

CREATE TABLE otp_verifications (
  payment_id uuid PRIMARY KEY,
  code_hash bytea NOT NULL,
  result text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE otp_outbox_events (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
```

#### 4. `ledger-db` Schema (`apps/ledger-service/migrations/`)

```sql
CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY,
  code text UNIQUE NOT NULL, -- 'TUITION_POSTING', 'CUSTOMER_POSTING'
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE journals (
  id uuid PRIMARY KEY,
  payment_id uuid UNIQUE NOT NULL, -- Exactly one journal per payment (INV-003)
  operation text NOT NULL CHECK (operation = 'CAPTURE'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE journal_entries (
  journal_id uuid NOT NULL REFERENCES journals(id),
  account_id uuid NOT NULL, -- Payer account UUID or TUITION_POSTING account UUID
  signed_amount_vnd bigint NOT NULL CHECK (signed_amount_vnd <> 0),
  PRIMARY KEY (journal_id, account_id)
);

CREATE TABLE ledger_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);

-- Invariant INV-003 Trigger: Balanced Double-Entry
CREATE OR REPLACE FUNCTION verify_journal_balanced() RETURNS trigger AS $$
DECLARE
  balance_sum bigint;
BEGIN
  SELECT coalesce(sum(signed_amount_vnd), 0) INTO balance_sum
  FROM journal_entries WHERE journal_id = NEW.journal_id;
  IF balance_sum <> 0 THEN
    RAISE EXCEPTION 'INV-003 Violation: Journal % is unbalanced (sum = %)', NEW.journal_id, balance_sum;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

#### 5. `notification-db` Schema (`apps/notification-service/migrations/`)

```sql
CREATE TABLE email_deliveries (
  dedupe_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('OTP_EMAIL', 'RECEIPT_EMAIL')),
  payment_id uuid NOT NULL,
  recipient_email text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN', 'SKIPPED_EXPIRED', 'DLQ')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
```

#### 6. `reconciliation-db` Schema (`apps/reconciliation-service/migrations/`)

```sql
CREATE TABLE reconciliation_pages (
  id uuid PRIMARY KEY,
  actor text NOT NULL,
  input_cursor text,
  next_cursor text,
  matched integer NOT NULL,
  quarantined integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE reconciliation_discrepancies (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  discrepancy_type text NOT NULL,
  details jsonb NOT NULL,
  resolved boolean NOT NULL DEFAULT false,
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE work_redrives (
  id uuid PRIMARY KEY,
  work_id uuid NOT NULL,
  service_name text NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  previous_attempts integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
```

### 5.3 Drain-First Cutover & Data Migration Protocol

To guarantee zero duplicate debits, zero lost in-flight holds, and zero writer overlap during the monolithic to microservices cutover:

```mermaid
sequenceDiagram
    autonumber
    actor Ops as DevOps / Operator
    participant Mono as Monolith (Banking)
    participant Debezium as CDC Connectors
    participant TargetDB as Target DBs (account-db, etc.)
    participant Micro as Microservices Stack

    Ops->>Mono: 1. Enable DRAIN_MODE (Reject new POST /payments with 503)
    Note over Mono: Existing in-flight payments allowed 60s to settle or stall
    Ops->>Mono: 2. Verify in-flight count == 0 (SELECT count(*) FROM outbox WHERE status='PENDING')
    Ops->>Mono: 3. Stop Monolith containers (docker compose stop banking banking-settlement-worker)
    Ops->>Debezium: 4. Await CDC flush: verify replication slot lag == 0 bytes

    Note over Ops,TargetDB: 5. Slice & Load Tables into Dedicated Databases
    Ops->>TargetDB: Run DDL Migrations on all 6 PostgreSQL databases
    Ops->>TargetDB: Dump & Restore table slices (customers->account-db, payments->payment-db, etc.)
    Ops->>TargetDB: 6. Run Data Integrity Checksum Assertions (Balances, Guard count, Journal sums)

    Ops->>Micro: 7. Start Microservices Stack & new Debezium CDC Connectors
    Ops->>Ops: 8. Disable DRAIN_MODE at Nginx Edge Gateway
    Micro-->>Ops: All services healthy & accepting traffic
```

#### Migration Data Integrity Assertions:

1. `SELECT sum(posted_balance_vnd) FROM banking-db.accounts == SELECT sum(posted_balance_vnd) FROM account-db.accounts`
2. `SELECT sum(reserved_vnd) FROM banking-db.accounts == SELECT sum(reserved_vnd) FROM account-db.accounts`
3. `SELECT count(*) FROM banking-db.holds WHERE status='ACTIVE' == SELECT count(*) FROM account-db.fund_reservations WHERE status='ACTIVE'`
4. `SELECT count(*) FROM banking-db.obligation_guards == SELECT count(*) FROM payment-db.obligation_guards`
5. `SELECT count(*) FROM banking-db.journals == SELECT count(*) FROM ledger-db.journals`

---

## 6. Internal Communication Contracts & Event Ordering

### 6.1 gRPC Service Definitions (Protobuf v3)

#### 1. `account_service.proto` (`packages/contracts/proto/ibanking/account/v1/`)

```protobuf
syntax = "proto3";

package ibanking.account.v1;

service AccountService {
  rpc GetWallet (GetWalletRequest) returns (GetWalletResponse);
  rpc ReserveFunds (ReserveFundsRequest) returns (ReserveFundsResponse);
  rpc CaptureReservation (CaptureReservationRequest) returns (CaptureReservationResponse);
  rpc ReleaseReservation (ReleaseReservationRequest) returns (ReleaseReservationResponse);
  rpc GetReservation (GetReservationRequest) returns (GetReservationResponse);
}

message GetWalletRequest {
  string payer_id = 1;
}

message GetWalletResponse {
  string account_id = 1;
  int64 posted_balance_vnd = 2;
  int64 reserved_vnd = 3;
  int64 available_balance_vnd = 4;
  string customer_email = 5;
  string customer_full_name = 6;
}

message ReserveFundsRequest {
  string account_id = 1;
  string payment_id = 2;
  int64 amount_vnd = 3;
  int64 ttl_seconds = 4; // Defaults to 900s (15m)
}

enum ReservationResult {
  RESERVATION_RESULT_UNSPECIFIED = 0;
  RESERVATION_RESULT_SUCCESS = 1;
  RESERVATION_RESULT_INSUFFICIENT_FUNDS = 2;
  RESERVATION_RESULT_ACCOUNT_NOT_FOUND = 3;
  RESERVATION_RESULT_ALREADY_RESERVED = 4; // Idempotent return
}

message ReserveFundsResponse {
  ReservationResult result = 1;
  string reservation_id = 2;
  int64 resulting_available_vnd = 3;
}

message CaptureReservationRequest {
  string payment_id = 1;
  int64 amount_vnd = 2;
  string operation_reference = 3;
}

enum CaptureResult {
  CAPTURE_RESULT_UNSPECIFIED = 0;
  CAPTURE_RESULT_SUCCESS = 1;
  CAPTURE_RESULT_ALREADY_CAPTURED = 2; // Idempotent return
  CAPTURE_RESULT_RESERVATION_NOT_FOUND = 3;
  CAPTURE_RESULT_RESERVATION_RELEASED = 4;
}

message CaptureReservationResponse {
  CaptureResult result = 1;
  int64 captured_amount_vnd = 2;
  string captured_at_iso = 3;
}

message ReleaseReservationRequest {
  string payment_id = 1;
  string reason = 2;
}

enum ReleaseResult {
  RELEASE_RESULT_UNSPECIFIED = 0;
  RELEASE_RESULT_SUCCESS = 1;
  RELEASE_RESULT_ALREADY_RELEASED = 2; // Idempotent return
  RELEASE_RESULT_ALREADY_CAPTURED = 3; // Cannot release captured funds!
  RELEASE_RESULT_RESERVATION_NOT_FOUND = 4;
}

message ReleaseReservationResponse {
  ReleaseResult result = 1;
  string released_at_iso = 2;
}

message GetReservationRequest {
  string payment_id = 1;
}

message GetReservationResponse {
  string reservation_id = 1;
  string status = 2; // ACTIVE, CAPTURED, RELEASED
  int64 amount_vnd = 3;
  string created_at_iso = 4;
}
```

#### 2. `verification_service.proto` (`packages/contracts/proto/ibanking/verification/v1/`)

```protobuf
syntax = "proto3";

package ibanking.verification.v1;

service VerificationService {
  rpc CreateChallenge (CreateChallengeRequest) returns (CreateChallengeResponse);
  rpc VerifyChallenge (VerifyChallengeRequest) returns (VerifyChallengeResponse);
}

message CreateChallengeRequest {
  string payment_id = 1;
  string payer_id = 2;
  string recipient_email = 3;
  int64 amount_vnd = 4;
}

message CreateChallengeResponse {
  string challenge_id = 1;
  string expires_at_iso = 2;
  int32 ttl_seconds = 3;
}

message VerifyChallengeRequest {
  string payment_id = 1;
  string otp_code = 2;
}

enum VerifyChallengeResult {
  VERIFY_CHALLENGE_RESULT_UNSPECIFIED = 0;
  VERIFY_CHALLENGE_RESULT_SUCCESS = 1;
  VERIFY_CHALLENGE_RESULT_ALREADY_CONSUMED = 2; // Idempotent return
  VERIFY_CHALLENGE_RESULT_INVALID_CODE = 3;
  VERIFY_CHALLENGE_RESULT_EXPIRED = 4;
  VERIFY_CHALLENGE_RESULT_LOCKED = 5;
  VERIFY_CHALLENGE_RESULT_NOT_FOUND = 6;
}

message VerifyChallengeResponse {
  VerifyChallengeResult result = 1;
  int32 remaining_attempts = 2;
}
```

#### 3. `ledger_service.proto` (`packages/contracts/proto/ibanking/ledger/v1/`)

```protobuf
syntax = "proto3";

package ibanking.ledger.v1;

service LedgerService {
  rpc PostCaptureJournal (PostCaptureJournalRequest) returns (PostCaptureJournalResponse);
  rpc GetJournal (GetJournalRequest) returns (GetJournalResponse);
}

message PostCaptureJournalRequest {
  string payment_id = 1;
  string payer_account_id = 2;
  int64 amount_vnd = 3;
}

message PostCaptureJournalResponse {
  string journal_id = 1;
  bool already_posted = 2; // Idempotent return
  string posted_at_iso = 3;
}

message GetJournalRequest {
  string payment_id = 1;
}

message JournalEntryItem {
  string account_id = 1;
  int64 signed_amount_vnd = 2;
}

message GetJournalResponse {
  string journal_id = 1;
  string payment_id = 2;
  string operation = 3;
  string posted_at_iso = 4;
  repeated JournalEntryItem entries = 5;
}
```

### 6.2 Kafka Event Topology & Partitioning Strategy

| Topic Name                      | Partition Key | Emitting Service                          | Consumer Services                       | Payload Details                                                                                                     |
| :------------------------------ | :------------ | :---------------------------------------- | :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `banking.payment.events.v1`     | `payerId`     | `payment-service`                         | `history-projection`, `reconciliation`  | `payment.initiated.v1`, `payment.hold-placed.v1`, `payment.captured.v1`, `payment.failed.v1`                        |
| `banking.account.events.v1`     | `customerId`  | `account-service`                         | `history-projection`, `reconciliation`  | `account.balance-updated.v1`, `account.funds-reserved.v1`, `account.funds-captured.v1`, `account.funds-released.v1` |
| `banking.settlement.signals.v1` | `paymentId`   | `payment-service`                         | `payment-service` (Saga Worker)         | `saga.step-ready.v1`, `revalidate-requested.v1`, `resolve-requested.v1`                                             |
| `banking.email.requests.v1`     | `payerId`     | `verification-service`, `payment-service` | `notification-service`                  | `kind: 'OTP_EMAIL'`, `kind: 'RECEIPT_EMAIL'`                                                                        |
| `banking.email.retry.15s.v1`    | `payerId`     | `notification-service`                    | `notification-service`                  | Tier 1 exponential backoff delay topic                                                                              |
| `banking.email.retry.60s.v1`    | `payerId`     | `notification-service`                    | `notification-service`                  | Tier 2 exponential backoff delay topic                                                                              |
| `banking.email.dlq.v1`          | `payerId`     | `notification-service`                    | Dead-Letter Queue (Audited by `ops.ts`) | Poison pill / exhausted deliveries after 4 attempts                                                                 |
| `banking.email.events.v1`       | `payerId`     | `notification-service`                    | `history-projection`                    | `delivery-recorded.v1` (`status: ACCEPTED_BY_SMTP`)                                                                 |

### 6.3 Debezium Multi-Connector CDC Configuration

Each database runs its own dedicated Debezium connector and Postgres replication slot:

1. `account-outbox-connector`: slot `account_cdc_slot`, table `account-db.account_outbox_events` -> `banking.account.events.v1`
2. `payment-outbox-connector`: slot `payment_cdc_slot`, table `payment-db.payment_outbox_events` -> `banking.payment.events.v1`, `banking.settlement.signals.v1`
3. `verification-outbox-connector`: slot `verification_cdc_slot`, table `verification-db.otp_outbox_events` -> `banking.email.requests.v1`
4. `ledger-outbox-connector`: slot `ledger_cdc_slot`, table `ledger-db.ledger_outbox_events` -> `banking.ledger.events.v1`

### 6.4 Resolution of Global Payer Sequence & Watermark Assumptions

#### The Architectural Challenge:

In the monolith, a single table `payer_watermarks` generated a single monotonic integer `payer_seq` per payer across payments, accounts, and notifications. In a distributed architecture with 4 independent PostgreSQL databases, maintaining a single global integer sequence across databases is an anti-pattern requiring distributed locking.

#### The Distributed Event Ordering Specification:

1. **Partitioning by `payerId`**: All events for a given customer (`payerId`) are published using `payerId` as the Kafka partition key. Kafka strictly guarantees **total FIFO order per partition**.
2. **Correlation & Causation Metadata**: Every event envelope carries:
   ```json
   {
     "eventId": "uuid-v4",
     "eventType": "banking.payment.captured.v1",
     "aggregateType": "Payment",
     "aggregateId": "payment-uuid",
     "aggregateVersion": 3,
     "payerId": "payer-uuid",
     "correlationId": "originating-request-uuid",
     "causationId": "command-or-step-uuid",
     "occurredAtUs": "2026-11-18T08:30:00.123456Z"
   }
   ```
3. **Projection Watermark Floor**: The `history-projection-service` maintains the consumer offset watermark per Kafka partition `(topic, partition, offset)`. Microsecond timestamp `occurredAtUs` determines deterministic sorting (`sortAtIso`) in MongoDB, eliminating reliance on a single database integer sequence.

### 6.5 Transactional Inbox & Consumer Deduplication

Every asynchronous consumer service (`notification-service`, `history-projection-service`, `reconciliation-service`) implements a local `consumer_inbox` table. When consuming an event:

1. `BEGIN` local transaction.
2. `INSERT INTO consumer_inbox (consumer_name, event_id, event_type) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`.
3. If 0 rows inserted, the event has already been processed: `COMMIT` and acknowledge Kafka offset (no-op duplicate suppression).
4. If 1 row inserted, execute consumer business logic and commit atomically with the inbox record.

---

## 7. Durable Saga Orchestration & Revised Workflows

### 7.1 In-Process Saga Orchestration Engine Design

The Saga Orchestrator in `payment-service` coordinates multi-service business transactions across `Payment`, `Account`, `Verification`, and `Ledger` services.

```mermaid
stateDiagram-v2
    [*] --> INITIATED: Customer POST /payments
    INITIATED --> AWAITING_OTP: Challenge Created
    AWAITING_OTP --> PROCESSING: Valid OTP Verified
    AWAITING_OTP --> EXPIRED: 5-min TTL Elapsed

    state "Saga Step: Revalidation & Hold" as RevalStep {
        PROCESSING --> CLAIMING_GUARD: Claim obligation_guard
        CLAIMING_GUARD --> RESERVING_FUNDS: Guard Claimed
        CLAIMING_GUARD --> FAILED: Guard Occupied (TC-CON-02)
        RESERVING_FUNDS --> AWAITING_UNIVERSITY: ReserveFunds Success
        RESERVING_FUNDS --> COMPENSATING_GUARD: Insufficient Funds (TC-CON-01)
        COMPENSATING_GUARD --> FAILED: Guard Released
    }

    state "Saga Step: University Resolution" as UnivStep {
        AWAITING_UNIVERSITY --> CAPTURING_ACCOUNT: Univ ACCEPTED
        AWAITING_UNIVERSITY --> RELEASING_HOLD: Univ REJECTED / CLOSED
        AWAITING_UNIVERSITY --> AWAITING_UNIVERSITY: Timeout -> Inquiry Retry
    }

    state "Saga Step: Capture & Posting" as CaptureStep {
        CAPTURING_ACCOUNT --> POSTING_LEDGER: Balance Captured
        POSTING_LEDGER --> SUCCEEDED: Journal Posted
    }

    state "Saga Step: Compensation" as ReleaseStep {
        RELEASING_HOLD --> FAILED: Funds Released & Guard Deleted
    }

    SUCCEEDED --> [*]
    FAILED --> [*]
    EXPIRED --> [*]
```

#### Orchestrator Durability Principles:

- **Lease Fencing (`claim_token`, `lease_until`)**: Background worker processes claim saga steps using `FOR UPDATE SKIP LOCKED`. A UUID `claim_token` and `lease_until = clock_timestamp() + interval '10 seconds'` protect against split-brain execution during worker pauses.
- **Forward Recovery**: Once University confirms `ACCEPTED`, the saga **must go forward**. It will retry Account capture and Ledger journal posting until both succeed. Compensating an accepted tuition debt is forbidden.
- **Backward Recovery (Compensation)**: If revalidation encounters `INSUFFICIENT_FUNDS`, the saga releases the claimed `obligation_guard`. If University reports `REJECTED`, the saga calls `AccountService.ReleaseReservation` and releases the guard.

### 7.2 Workflow 1: Payment Initiation & OTP Challenge

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant Gateway as API Gateway (:8080)
    participant Payment as Payment Service
    participant Account as Account Service (gRPC)
    participant Verification as Verification Service (gRPC)
    participant Kafka as Kafka Outbox

    Customer->>Gateway: POST /api/v1/payments (Idempotency-Key)
    Gateway->>Payment: Route Request
    Payment->>Payment: Check payment_operations (Idempotency Lock)

    Payment->>Account: gRPC GetWallet(payerId)
    Account-->>Payment: posted, reserved, availableVnd, email

    Payment->>Payment: Check Affordability & Active Limits

    Payment->>Verification: gRPC CreateChallenge(paymentId, email, amount)
    Verification->>Verification: DB: INSERT otp_challenges (ACTIVE)
    Verification->>Kafka: Outbox: banking.email.requests.v1 (OTP_EMAIL)
    Verification-->>Payment: challenge_id, expires_at

    Payment->>Payment: DB: BEGIN<br>INSERT payments (PENDING_OTP)<br>INSERT payment_sagas (current_step='AWAITING_OTP')<br>INSERT payment_operations<br>COMMIT
    Payment->>Kafka: Outbox: banking.payment.initiated.v1

    Payment-->>Customer: 201 Created (paymentId, PENDING_OTP, expiresAt)
```

### 7.3 Workflow 2: OTP Authorization & Revalidation Enqueue

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant Gateway as API Gateway (:8080)
    participant Payment as Payment Service
    participant Verification as Verification Service (gRPC)
    participant Kafka as Kafka

    Customer->>Gateway: POST /api/v1/payments/:id/verify-otp
    Gateway->>Payment: Route Request
    Payment->>Payment: Check payment_operations (Replay Guard)

    Payment->>Verification: gRPC VerifyChallenge(paymentId, code)
    Verification->>Verification: DB: Atomic consume & check attempts
    alt Invalid Code / Locked / Expired
        Verification-->>Payment: VERIFY_CHALLENGE_RESULT_INVALID_CODE
        Payment-->>Customer: 400 Bad Request / 409 Conflict
    else Valid Code
        Verification-->>Payment: VERIFY_CHALLENGE_RESULT_SUCCESS
        Payment->>Payment: DB: BEGIN<br>UPDATE payments SET status = 'PROCESSING'<br>UPDATE payment_sagas SET current_step = 'REVALIDATE', next_attempt_at = clock_timestamp()<br>INSERT payment_operations<br>COMMIT
        Payment->>Kafka: Outbox: banking.settlement.signals.v1 (revalidate-requested.v1)
        Payment-->>Customer: 202 Accepted (PROCESSING)
    end
```

### 7.4 Workflow 3: Revalidation & Non-Blocking Distributed Hold Placement

> [!IMPORTANT]
> **Corrected Distributed Boundary**: The local transaction in `payment-db` is committed **before** calling `AccountService.ReserveFunds`. No database locks are held across the network!

```mermaid
sequenceDiagram
    autonumber
    participant Worker as Saga Worker (Payment Svc)
    participant PaymentDB as Payment DB
    participant Tuition as University Tuition (:3102)
    participant Account as Account Service (gRPC)
    participant Kafka as Kafka

    Worker->>PaymentDB: 1. Claim Saga Step (REVALIDATE) via SKIP LOCKED
    Worker->>Tuition: 2. REST GET /v1/students/:mssv/tuition (Verify Open Debt)
    Tuition-->>Worker: Obligation details, amount, status: OPEN

    Note over Worker,PaymentDB: Local DB Transaction 1: Claim In-Flight Guard
    Worker->>PaymentDB: BEGIN<br>INSERT INTO obligation_guards (obligation_id, payment_id)<br>COMMIT
    alt Obligation Already Guarded (TC-CON-02 Race)
        Worker->>PaymentDB: BEGIN<br>UPDATE payments SET status = 'FAILED', failure_code = 'GUARD_OCCUPIED'<br>UPDATE payment_sagas SET status = 'FAILED'<br>COMMIT
        Worker->>Kafka: Outbox: banking.payment.failed.v1
    else Guard Claimed Successfully
        Note over Worker,Account: Non-Blocking Remote Call (No open DB tx!)
        Worker->>Account: 3. gRPC ReserveFunds(accountId, paymentId, amountVnd)
        Account->>Account: DB: Atomic update posted-reserved >= amount<br>INSERT fund_reservations (ACTIVE)<br>COMMIT

        alt Insufficient Funds (TC-CON-01 Race)
            Account-->>Worker: RESERVATION_RESULT_INSUFFICIENT_FUNDS
            Note over Worker,PaymentDB: Local DB Transaction 2: Compensate Guard & Mark Failed
            Worker->>PaymentDB: BEGIN<br>DELETE FROM obligation_guards WHERE payment_id = ...<br>UPDATE payments SET status = 'FAILED', failure_code = 'INSUFFICIENT_FUNDS'<br>UPDATE payment_sagas SET status = 'FAILED'<br>COMMIT
            Worker->>Kafka: Outbox: banking.payment.failed.v1
        else Funds Reserved Successfully
            Account-->>Worker: RESERVATION_RESULT_SUCCESS
            Note over Worker,PaymentDB: Local DB Transaction 2: Transition to Awaiting University
            Worker->>PaymentDB: BEGIN<br>UPDATE payments SET status = 'AWAITING_UNIVERSITY', accept_until = ...<br>UPDATE payment_sagas SET current_step = 'RESOLVE'<br>COMMIT
            Worker->>Kafka: Outbox: banking.payment.hold-placed.v1<br>banking.settlement.signals.v1 (resolve-requested.v1)
        end
    end
```

### 7.5 Workflow 4: University Resolution & Account-First Capture Saga

```mermaid
sequenceDiagram
    autonumber
    participant Callback as University Webhook / Worker
    participant Payment as Payment Service (Saga)
    participant Account as Account Service (gRPC)
    participant Ledger as Ledger Service (gRPC)
    participant Kafka as Kafka

    Callback->>Payment: Webhook / Inquiry result: ACCEPTED
    Payment->>Payment: DB: Deduplicate via university_inbox<br>Verify request_fingerprint

    Note over Payment,Account: Step 1: Account-First Atomic Balance Capture (INV-001)
    Payment->>Account: gRPC CaptureReservation(paymentId, amountVnd)
    Account->>Account: DB: BEGIN<br>UPDATE accounts SET posted = posted - amount, reserved = reserved - amount<br>UPDATE fund_reservations SET status = 'CAPTURED'<br>INSERT account_operations (type='CAPTURE')<br>COMMIT
    Account-->>Payment: CAPTURE_RESULT_SUCCESS (or ALREADY_CAPTURED)

    Note over Payment,Ledger: Step 2: Idempotent Double-Entry Ledger Posting (INV-003)
    Payment->>Ledger: gRPC PostCaptureJournal(paymentId, payerAccountId, amountVnd)
    Ledger->>Ledger: DB: BEGIN<br>INSERT INTO journals (id, payment_id, 'CAPTURE')<br>INSERT INTO journal_entries (payer: -amount, tuition_clearing: +amount)<br>COMMIT
    Ledger-->>Payment: journal_id, already_posted = false (or true)

    Note over Payment,Payment: Step 3: Terminal Finalization & Guard Deletion
    Payment->>Payment: DB: BEGIN<br>UPDATE payments SET status = 'SUCCEEDED', outcome_evidence = ...<br>DELETE FROM obligation_guards WHERE payment_id = ...<br>UPDATE payment_sagas SET status = 'COMPLETED'<br>COMMIT
    Payment->>Kafka: Outbox: banking.payment.captured.v1<br>banking.email.requests.v1 (RECEIPT_EMAIL)
```

### 7.6 Workflow 5: Terminal Rejection / Closure & Hold Release

When University Tuition reports `REJECTED` or `CLOSED`:

1. `Payment Service` records rejection evidence in `university_inbox`.
2. `Payment Service` calls `Account Service` via gRPC: `ReleaseReservation(paymentId, reason)`.
3. `Account Service` executes local transaction:
   - `UPDATE accounts SET reserved_vnd = reserved_vnd - amount WHERE id = accountId`
   - `UPDATE fund_reservations SET status = 'RELEASED', resolved_at = clock_timestamp()`
   - `INSERT INTO account_operations (type='RELEASE')`
4. `Payment Service` transitions `payments` to `FAILED`, deletes `obligation_guards`, and emits `banking.payment.failed.v1`.
5. Payer's available balance is immediately restored without ledger entries (`0` journals).

### 7.7 Invariant Preservation Proofs (`INV-001`, `INV-002`, `INV-003`, `INV-006`)

1. **`INV-001` (Balance Coverage & Non-Negative Funds)**:
   - _Proof_: In `account-db`, the check constraint `CHECK (reserved_vnd <= posted_balance_vnd AND posted_balance_vnd >= 0)` is strictly enforced by PostgreSQL. Every fund reservation executes `posted_balance_vnd - reserved_vnd >= $2`. No money leaves the wallet without an active hold.
2. **`INV-002` (At Most One Settlement Per Obligation)**:
   - _Proof_: Guaranteed by dual guards: local `obligation_guards.obligation_id` PK in `payment-db` during in-flight hold, and remote `settlements.obligation_id` UNIQUE in `tuition-db` during terminal decision.
3. **`INV-003` (Exactly One Double-Entry Debit Per Payment)**:
   - _Proof_: In `ledger-db`, `journals.payment_id` is declared `UNIQUE`. Even under arbitrary retries or network replays, exactly 1 journal header with balanced debit/credit legs can ever commit.
4. **`INV-006` (Single-Use 5-Minute OTP)**:
   - _Proof_: In `verification-db`, `otp_challenges.expires_at <= created_at + 5 minutes`. Verification uses `UPDATE ... WHERE status = 'ACTIVE' RETURNING id`. Exactly one caller receives `VERIFY_CHALLENGE_RESULT_SUCCESS`.

---

## 8. Financial Consistency & Ledger Architecture

### 8.1 Evaluation of Ledger-First vs. Account-First Capture

| Criterion                 | Ledger-First Capture                                                                                                                                            | Account-First Capture (Recommended)                                                                                                                                         |
| :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Execution Flow**        | 1. Ledger posts Journal.<br>2. Account captures balance.                                                                                                        | 1. Account captures balance & reservation.<br>2. Ledger posts Journal.                                                                                                      |
| **Partial Failure Risk**  | If Account capture fails unexpectedly, Ledger holds a permanent audit record of a debit that never left the wallet. Compensating a journal creates audit noise. | If Ledger posting fails/times out, Account has already captured funds and holds an immutable `account_operations` record. The saga retries Ledger posting until successful. |
| **Customer Perception**   | Payer balance remains held while ledger shows captured.                                                                                                         | Payer balance updates immediately to final captured state; zero risk of funds being re-spent or released.                                                                   |
| **Audit Alignment**       | Ledger leads financial state.                                                                                                                                   | Balance mutation and operation log are atomic in the source-of-funds authority (`Account Service`), followed by idempotent ledger journal recording.                        |
| **Architectural Verdict** | Requires complex compensation or dangling journal cleanup.                                                                                                      | **Recommended**: Strong consistency on wallet balance; eventual consistency on general ledger with forward recovery guarantee.                                              |

### 8.2 Consistency Model: Balance Capture vs. Accounting Lag

1. **Strict Balance Invariant (`INV-001`)**: Enforced with **immediate, strong consistency** within `account-db`. Balance cannot go negative or become over-reserved under any interleaving.
2. **Accounting Lag vs. Invariant Violation**:
   - When Account captures the balance, the transaction enters an **accounting lag** window until Ledger records the journal.
   - **This is NOT an invariant violation**: At no point is money created, destroyed, or double-spent. The `account_operations` record explicitly anchors the debit to `paymentId`.
   - The Saga Orchestrator guarantees forward recovery: `PostCaptureJournal` is retried with exponential backoff until `ledger-service` commits.
   - If the lag exceeds 60 seconds, `reconciliation-service` alerts on `ACCOUNTING_LAG_DETECTED` and forces a forward recovery push.

### 8.3 Proof of At-Most-Once Financial Effects & Eventual Completion

- **At-Most-Once Balance Capture**:
  - `fund_reservations` state machine: `ACTIVE` -> `CAPTURED` or `RELEASED`.
  - Atomic conditional update: `UPDATE fund_reservations SET status = 'CAPTURED' WHERE id = $1 AND status = 'ACTIVE'`.
  - Exactly one call succeeds; subsequent calls encounter `status = 'CAPTURED'` and return `CAPTURE_RESULT_ALREADY_CAPTURED`.
- **At-Most-Once Ledger Posting**:
  - `journals.payment_id` has a PostgreSQL `UNIQUE` constraint.
  - Any duplicate RPC attempt hits `ON CONFLICT (payment_id) DO NOTHING` and returns `already_posted = true`.
- **Eventual Completion**:
  - Because both `CaptureReservation` and `PostCaptureJournal` are strictly idempotent, the saga can be retried indefinitely until both acknowledge.

---

## 9. Distributed Failure Scenarios, Concurrency & Recovery

### 9.1 Failure Scenario Matrix (`DF-01` through `DF-12`)

| ID          | Failure Mode & Point of Failure                                                            | System State at Crash                                                                | Invariant Defense                                              | Recovery Mechanism                                                                                                                                                                                                                   |
| :---------- | :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`DF-01`** | **Orphan OTP Challenge**: Crash after `CreateChallenge`, before `payments` commit          | Challenge is `ACTIVE` in `verification-db`; no payment in `payment-db`.              | No money reserved; no obligation guarded.                      | Verification TTL expires after 5 minutes; background sweep marks `EXPIRED`. Zero leak.                                                                                                                                               |
| **`DF-02`** | **Lost OTP Verification Response**: Network drops during `VerifyChallenge` reply           | OTP is `CONSUMED` in `verification-db`; payment still `PENDING_OTP` in `payment-db`. | `INV-006` preserved; single-use OTP cannot be hijacked.        | `VerifyChallenge` is idempotent: checking `otp_verifications` returns `ALREADY_CONSUMED` on retry with same code within TTL, allowing Payment Service to advance to `PROCESSING`.                                                    |
| **`DF-03`** | **Network Timeout on `ReserveFunds`**: gRPC drops before response reaches Payment Svc      | Unknown whether funds were reserved in `account-db`.                                 | `INV-001` preserved; no balance overdrawn.                     | Payment Service treats timeout as **ambiguous** (NOT failure). Saga sets step to `RESERVATION_PENDING` and queries `GetReservation(paymentId)` or retries `ReserveFunds(paymentId)` (which returns `ALREADY_RESERVED` idempotently). |
| **`DF-04`** | **Payment Service Crash after `ReserveFunds`**: `SIGKILL` before `AWAITING_UNIVERSITY`     | Reservation is `ACTIVE` in `account-db`; payment still `PROCESSING` in `payment-db`. | Guard is claimed; funds are safely reserved.                   | Saga worker lease expires (~10s). Another worker claims the saga, queries `GetReservation`, confirms active hold, and advances payment to `AWAITING_UNIVERSITY`.                                                                     |
| **`DF-05`** | **Crash Mid-Capture (Account Captured, Ledger Pending)**: `SIGKILL` between Steps 1 and 2  | Balance captured in `account-db`; no journal in `ledger-db`.                         | Balance safe; temporary accounting lag.                        | Saga worker reclaims saga on lease expiry. Reads saga state, detects Account capture complete, calls `PostCaptureJournal` on Ledger, and finalizes payment.                                                                          |
| **`DF-06`** | **Ledger Service Outage during Capture**: `ledger-db` unavailable                          | Balance captured; Ledger RPC returning `UNAVAILABLE`.                                | Forward recovery policy.                                       | Saga retries `PostCaptureJournal` with exponential backoff (up to 24h). Reconciliation alerts if lag > 60s.                                                                                                                          |
| **`DF-07`** | **Concurrent Payments for Same Obligation (`TC-CON-02`)**: Two payers submit for same debt | Race at Step 1 of Revalidation.                                                      | `INV-002` strictly preserved.                                  | First payment inserts `obligation_guards`. Second payment raises `23505 Unique Violation`, fails immediately with `GUARD_OCCUPIED` without reserving funds.                                                                          |
| **`DF-08`** | **Concurrent Balance Race (`TC-CON-01`)**: Two payments race on single account balance     | Race at `ReserveFunds`.                                                              | `INV-001` strictly preserved.                                  | Account row locked during reservation. First payment succeeds; second payment fails `posted - reserved >= amount` predicate and returns `INSUFFICIENT_FUNDS`.                                                                        |
| **`DF-09`** | **Lost University Webhook Callback**: Webhook dropped by network                           | Payment stuck in `AWAITING_UNIVERSITY`.                                              | Hold remains active; funds are **never** released prematurely. | Inquiry runner triggers `POST /v1/tuition-inquiries` after 30s. If University reports `ACCEPTED`, capture proceeds.                                                                                                                  |
| **`DF-10`** | **Tampered / Contradictory Callback Replay**: Malicious payload with mismatched evidence   | Invalid webhook hits endpoint.                                                       | Zero financial effect.                                         | Signature verified via HMAC-SHA256. Payload evidence compared against pinned `request_fingerprint`. Mismatch quarantined in `settlement_quarantine` with HTTP `409`.                                                                 |
| **`DF-11`** | **Stale Worker Split-Brain**: Worker A pauses (15s GC), Worker B claims lease              | Two workers executing same step.                                                     | Concurrency lease fencing.                                     | All saga updates check `claim_token = $claimToken`. Worker A's update affects 0 rows, detects stale lease, and aborts immediately.                                                                                                   |
| **`DF-12`** | **MongoDB Projection Node Crash**: `rs0` primary fails                                     | Read model temporarily down.                                                         | CQRS read fallback.                                            | `history-projection-service` pauses consumer commits. History read queries detect projection failure and fall back to internal gRPC queries to `Payment` and `Account` services.                                                     |

### 9.2 Ambiguous Network Timeouts & Intent Verification

> [!IMPORTANT]
> **Cardinal Rule of Distributed Finance**: A network timeout (gRPC `DEADLINE_EXCEEDED` or `UNAVAILABLE`) is **NOT** a failure; it is an **indeterminate outcome**.  
> The orchestrator must never assume a timed-out call did not execute. It must:
>
> 1. Never execute a compensating action on an ambiguous timeout without verification.
> 2. Query the target service's query/intent API (`GetReservation`, `GetJournal`, `GetPaymentStatus`) using the correlation ID / payment ID.
> 3. If the target service processed the request, proceed forward. If the target service has no record of the request, safely retry.

### 9.3 Concurrency Control Races (`TC-CON-01` & `TC-CON-02`)

- **`TC-CON-01` (Balance Race)**:
  - 10 concurrent payments attempt to reserve 2,000,000 VND on an account with posted balance 5,000,000 VND.
  - Serialization is enforced by `account-db` via pessimistic row lock on `accounts` or atomic update:
    ```sql
    UPDATE accounts
    SET reserved_vnd = reserved_vnd + 2000000
    WHERE id = $accountId AND posted_balance_vnd - reserved_vnd >= 2000000;
    ```
  - Exactly 2 payments succeed (total reserved = 4,000,000 VND); 8 payments receive 0 rows updated and return `RESERVATION_RESULT_INSUFFICIENT_FUNDS`.
- **`TC-CON-02` (Obligation Race)**:
  - 5 concurrent payments attempt to settle the same obligation `DEMO001`.
  - Handled by `payment-db`:
    ```sql
    INSERT INTO obligation_guards (obligation_id, payment_id) VALUES ($obligationId, $paymentId);
    ```
  - Exactly 1 payment succeeds; 4 payments raise unique constraint violation and fail with `GUARD_OCCUPIED`.

### 9.4 Five-Way Cross-Boundary Distributed Reconciliation

The `reconciliation-service` performs continuous background audits across all 5 participating systems:

```mermaid
flowchart LR
    REC[Reconciliation Service]

    REC <-->|1. Cursor Pagination| UNIV[University Tuition]
    REC <-->|2. Guard & Status Audit| PAY[Payment Service]
    REC <-->|3. Balance & Hold Audit| ACC[Account Service]
    REC <-->|4. Double-Entry Audit| LED[Ledger Service]
    REC <-->|5. Expired TTL Audit| VER[Verification Service]
```

1. **Tuition vs. Payment Audit**: Paginate University `/v1/tuition-export`. Match each University settlement against `payment-db.payments`. If University settled but Payment is not `SUCCEEDED`, force capture saga completion.
2. **Account vs. Ledger Audit**: Query `account_operations` where `type = 'CAPTURE'`. Assert that a matching record exists in `ledger-db.journals`. Flag any drift > 60s as `ACCOUNTING_LAG_ALERT`.
3. **Orphan Hold Audit**: Query `account-db.fund_reservations` where `status = 'ACTIVE'` and `created_at < clock_timestamp() - interval '20 minutes'`. Cross-reference `payment-db`. If payment is `FAILED` or non-existent, release the orphan hold.
4. **Quarantine Resolution**: Operator CLI (`packages/runtime/operations-cli.ts`) allows inspecting quarantined items and re-driving stalled work items.

---

## 10. API Compatibility, Edge Gateway & Read Fallback

### 10.1 Nginx Edge Gateway Configuration

The Edge Gateway (`gateway/default.conf.template`) preserves all existing URLs so that the frontend (`apps/web`) and external callers experience zero breaking changes:

```nginx
# iBanking Nginx Edge Gateway Configuration (:8080)

upstream account_upstream {
    server account-service:3105;
}

upstream payment_upstream {
    server payment-service:3101;
}

upstream history_projection_upstream {
    server history-projection-service:3106;
}

server {
    listen 80;

    # 1. Customer Authentication & Profile -> Account Service
    location /api/v1/auth/ {
        proxy_pass http://account_upstream;
    }
    location = /api/v1/me {
        proxy_pass http://account_upstream;
    }
    location = /api/v1/wallet {
        proxy_pass http://account_upstream;
    }
    location /api/admin/v1/accounts {
        proxy_pass http://account_upstream;
    }

    # 2. Payment Lifecycle & University Webhook -> Payment Service
    location /api/v1/payments {
        # Read queries with parameters routed to History Projection Service
        if ($request_method = GET) {
            proxy_pass http://history_projection_upstream;
        }
        proxy_pass http://payment_upstream;
    }
    location ~ ^/api/v1/payments/[^/]+/verify-otp$ {
        proxy_pass http://payment_upstream;
    }
    location /internal/v1/university/ {
        proxy_pass http://payment_upstream;
    }
    location /api/v1/tuition/ {
        proxy_pass http://payment_upstream;
    }

    # 3. CQRS History, Timelines & SSE -> History & Projection Service
    location ~ ^/api/v1/payments/[^/]+/timeline$ {
        proxy_pass http://history_projection_upstream;
    }
    location = /api/v1/events/stream {
        proxy_pass http://history_projection_upstream;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }

    # 4. Admin Durability Dashboard Probes
    location /api/admin/v1/durability/ {
        proxy_pass http://payment_upstream;
    }

    # 5. Frontend Static SPA
    location / {
        proxy_pass http://web:3100;
    }
}
```

### 10.2 CQRS Read-Your-Writes Guarantees & gRPC Fallback

To maintain read-your-writes consistency without direct cross-database access:

1. When a client performs a payment mutation, the response includes `{ paymentId, version, updatedAt }`.
2. When the client subsequently requests `GET /api/v1/payments/:id` or history:
   - `history-projection-service` queries MongoDB `payment_history_cases`.
   - If the MongoDB document is missing or its version is older than requested (lagging projection), `history-projection-service` **does not query `payment-db` directly**.
   - Instead, it issues a synchronous internal gRPC call `PaymentService.GetPayment(paymentId)` or `AccountService.GetWallet(payerId)` to retrieve the authoritative read DTO.
   - The authoritative read is returned to the client and asynchronously updates the MongoDB cache.

### 10.3 Real-Time SSE Stream Architecture

- Handled by `history-projection-service` via `GET /api/v1/events/stream`.
- Listens to Kafka topics `banking.payment.events.v1`, `banking.account.events.v1`, and `banking.email.events.v1`.
- When a browser connects with `Last-Event-ID: <occurredAtUs>`, the service executes a catch-up query against MongoDB to push all events that occurred after that timestamp, and then transitions seamlessly to live push.

---

## 11. Infrastructure, Docker Compose & Deployment Architecture

### 11.1 Docker Compose Services Topology (Single PostgreSQL Dev / Demo Topology)

```yaml
services:
  # --- Single PostgreSQL Instance Hosting 6 Isolated Logical Banking Databases ---
  banking-db:
    image: postgres:16.15-alpine
    command:
      - postgres
      - -c
      - wal_level=logical
      - -c
      - max_wal_senders=10
      - -c
      - max_replication_slots=10
      - -c
      - max_slot_wal_keep_size=1024MB
    environment:
      POSTGRES_DB: ibanking_root
      POSTGRES_USER: ibanking_admin
      POSTGRES_PASSWORD: ${BANKING_DB_ADMIN_PASSWORD}
    volumes:
      - banking-data:/var/lib/postgresql/data
      - ./docker/postgres/init-banking-logical-dbs.sh:/docker-entrypoint-initdb.d/01-init-banking-logical-dbs.sh:ro
    networks: [banking-data]
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -h 127.0.0.1 -U ibanking_admin -d ibanking_root']
      interval: 2s
      timeout: 2s
      retries: 20

  banking-read-mongo:
    image: mongo:7
    command: ['mongod', '--replSet', 'rs0', '--bind_ip_all']
    volumes: [mongo-data:/data/db]
    networks: [read-net]

  kafka:
    image: apache/kafka:3.9.1
    networks: [messaging]

  # --- Microservices (Isolated DB Credentials & Endpoints) ---
  account-service:
    build: { context: ., target: account-service }
    environment:
      GRPC_PORT: 50051
      HTTP_PORT: 3105
      DATABASE_URL: postgresql://account_user:account_password@banking-db:5432/account_db?schema=public
    networks: [banking-data, internal-grpc, messaging, edge]

  verification-service:
    build: { context: ., target: verification-service }
    environment:
      GRPC_PORT: 50052
      DATABASE_URL: postgresql://verification_user:verification_password@banking-db:5432/verification_db?schema=public
    networks: [banking-data, internal-grpc, messaging]

  ledger-service:
    build: { context: ., target: ledger-service }
    environment:
      GRPC_PORT: 50054
      DATABASE_URL: postgresql://ledger_user:ledger_password@banking-db:5432/ledger_db?schema=public
    networks: [banking-data, internal-grpc, messaging]

  payment-service:
    build: { context: ., target: payment-service }
    environment:
      HTTP_PORT: 3101
      GRPC_PORT: 50053
      DATABASE_URL: postgresql://payment_user:payment_password@banking-db:5432/payment_db?schema=public
      ACCOUNT_SERVICE_GRPC: account-service:50051
      VERIFICATION_SERVICE_GRPC: verification-service:50052
      LEDGER_SERVICE_GRPC: ledger-service:50054
      TUITION_BASE_URL: http://tuition:3102
    networks: [banking-data, internal-grpc, messaging, edge, partner]

  notification-service:
    build: { context: ., target: notification-service }
    environment:
      DATABASE_URL: postgresql://notification_user:notification_password@banking-db:5432/notification_db?schema=public
    networks: [banking-data, messaging]

  history-projection-service:
    build: { context: ., target: history-projection-service }
    environment:
      HTTP_PORT: 3106
      MONGO_URI: mongodb://banking-read-mongo:27017/banking_read?replicaSet=rs0
      ACCOUNT_SERVICE_GRPC: account-service:50051
      PAYMENT_SERVICE_GRPC: payment-service:50053
    networks: [read-net, messaging, edge, internal-grpc]

  reconciliation-service:
    build: { context: ., target: reconciliation-service }
    environment:
      DATABASE_URL: postgresql://reconciliation_user:reconciliation_password@banking-db:5432/reconciliation_db?schema=public
      PAYMENT_SERVICE_GRPC: payment-service:50053
      TUITION_BASE_URL: http://tuition:3102
    networks: [banking-data, internal-grpc, partner]

  # --- Gateways & External Systems ---
  gateway:
    image: nginx:1.27-alpine
    ports: ['8080:80']
    networks: [edge]

  tuition:
    build: { context: ., target: tuition }
    networks: [partner, tuition-net]

  student:
    build: { context: ., target: student }
    networks: [partner, student-net]
```

---

## 12. Incremental Implementation Roadmap & Risk Mitigation

```mermaid
gantt
    title Microservices Refactoring Roadmap
    dateFormat  YYYY-MM-DD
    section Phase 1: Contracts & Tooling
    Protobuf Definitions & Code Generation     :p1_1, 2026-11-20, 5d
    Shared gRPC Client/Server Adapters         :p1_2, after p1_1, 4d
    section Phase 2: Leaf Service Extraction
    Verification / OTP Service Extraction     :p2_1, after p1_2, 6d
    Notification Service Extraction            :p2_2, after p1_2, 5d
    section Phase 3: Core Financial Services
    Ledger Service Extraction                  :p3_1, after p2_1, 7d
    Account Service Extraction                 :p3_2, after p3_1, 8d
    section Phase 4: Payment Orchestration
    Payment Service Refactor & Saga Engine     :p4_1, after p3_2, 9d
    History Projection & SSE Extraction        :p4_2, after p4_1, 6d
    Reconciliation Service Extraction          :p4_3, after p4_1, 4d
    section Phase 5: Verification & Cutover
    Distributed Concurrency & Chaos Testing    :p5_1, after p4_3, 7d
    Full Regression & E2E Validation           :p5_2, after p5_1, 5d
```

### Phase-by-Phase Risk & Mitigation Plan

| Phase       | Milestone                            | Key Technical Risks                            | Mitigation Strategy                                                                                                      |
| :---------- | :----------------------------------- | :--------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| **Phase 1** | Protobuf & gRPC Infrastructure       | Numeric serialization mismatch of `bigint` VND | Represent monetary amounts as string `amount_vnd` and `int64` in protobuf, never IEEE-754 floats.                        |
| **Phase 2** | Verification & Notification Services | OTP delivery lost during transition            | Parallel consumer groups for notifications; verify delivery deduplication via `email_deliveries`.                        |
| **Phase 3** | Ledger & Account Services            | Accidental double-posting during ledger split  | Enforce `journals.payment_id UNIQUE` in `ledger-db`; verify atomic balance reservation via unit tests before deployment. |
| **Phase 4** | Payment Service & Saga Orchestrator  | Partial failure in 2-phase capture             | In-process Saga with lease fencing (`claim_token`); Account-first capture; forward recovery on Ledger.                   |
| **Phase 5** | Cutover & Chaos Testing              | Split-brain writers during cutover             | Execute Drain-First cutover protocol with checksum assertions before switching traffic.                                  |

---

## 13. Architecture Acceptance Criteria & Testing Strategy

### 13.1 Architecture Acceptance Criteria (AAC)

- **`AAC-01` (Clean Isolation)**: Zero cross-service database access. `tests/architecture-boundaries.spec.ts` verifies that no service imports Prisma clients or models from other services.
- **`AAC-02` (Balance Safety)**: `account-service` check constraints and atomic update prevent negative balance or over-reservation under 20 concurrent threads (`TC-CON-01`).
- **`AAC-03` (Single Obligation Settlement)**: Exactly 1 payment settles when 10 concurrent requests target the same obligation (`TC-CON-02`).
- **`AAC-04` (Ledger Immutability)**: `journals.payment_id` uniqueness and balanced debit/credit legs strictly verified on every payment finalization (`INV-003`).
- **`AAC-05` (Non-Blocking Transactions)**: No database transaction is held open during gRPC or HTTP RPCs.
- **`AAC-06` (Saga Crash Durability)**: If `payment-service` is killed (`SIGKILL`) at any saga step, the recovered worker reclaims the lease and completes the transaction without operator intervention.
- **`AAC-07` (Stateless Gateway & Auth)**: Nginx Edge Gateway routes all legacy endpoints transparently with zero breaking changes for web clients.
- **`AAC-08` (Idempotent Messaging)**: Consumers process duplicated Kafka messages cleanly using `consumer_inbox` with zero duplicated side effects.
- **`AAC-09` (Read-Your-Writes Consistency)**: Lagging MongoDB projections trigger synchronous gRPC fallback, ensuring fresh data for payers.
- **`AAC-10` (Drain-First Cutover Integrity)**: Checksums for balances, active holds, and obligation guards match 100% between monolithic `banking-db` and target microservice databases.

### 13.2 Testing Strategy

1. **Unit Testing**:
   - Pure domain models (`Payment`, `Money`, `OtpChallenge`, `Customer`) tested in isolation with zero network or database dependencies.
   - Application use-case handlers tested using in-memory mock adapters.
2. **gRPC Contract Testing**:
   - Automated schema compatibility checks using `buf breaking` and protobuf golden-file tests.
3. **Distributed Concurrency Tests (Mandatory)**:
   - **`TC-CON-01` (Balance Race)**: Launch 10 concurrent payments competing for the same account's funds. Assert that exactly enough payments settle to reach balance 0, and all remaining fail with `INSUFFICIENT_FUNDS`. Zero negative balances.
   - **`TC-CON-02` (Obligation Race)**: Launch 5 concurrent payments competing for the same tuition obligation. Assert that exactly 1 succeeds, and 4 fail with `GUARD_OCCUPIED`. Exactly 1 settlement in University.
4. **Distributed Chaos & Failure Tests**:
   - `SIGKILL` `payment-service` mid-capture -> verify automatic lease recovery and completion.
   - Pause `ledger-service` during capture -> verify forward recovery retries until Ledger resumes.
   - Network partition simulation -> verify timeouts are treated as ambiguous and queried safely.
5. **End-to-End Testing**:
   - Execute full Playwright suite (`tests/e2e.test.mjs`) through Nginx `:8080` from customer login to tuition payment, receipt email inspection in Mailpit, and Durability testing table queries.

---

## 14. Required Documentation & ADR Updates

Upon sign-off of this blueprint, the following repository documentation must be formally updated:

1. **New ADR**: Add `docs/adr/0009-microservices-decomposition-and-distributed-saga.md` documenting:
   - Decomposition of Banking into 7 microservices.
   - Decision to retain Authentication in Account Service.
   - Adoption of gRPC for internal RPC and Kafka for outbox CDC.
   - Account-first distributed capture saga preserving `INV-001`, `INV-002`, `INV-003`, `INV-006`.
2. **Architecture Documentation (`docs/03-architecture-and-boundaries.md`)**:
   - Update system boundary diagrams and service matrix to show 7 Banking services + 2 University services.
3. **Data Model & ERDs (`docs/diagrams/02-erd.dbml`)**:
   - Update ERD to reflect independent database schemas (`account-db`, `payment-db`, `verification-db`, `ledger-db`, `notification-db`, `reconciliation-db`).
4. **Sequence Diagrams (`docs/diagrams/06-payment-sequence.mmd`)**:
   - Update sequence diagrams to show non-blocking gRPC interactions between Payment, Account, Verification, and Ledger services.
5. **OpenAPI Specification (`docs/openapi.yaml`)**:
   - Document internal gRPC service contracts and edge API gateway routing rules.
6. **Progress Tracker (`PROGRESS.md`)**:
   - Log completion of the Architectural Audit and sign-off milestone for Phase 10 (Microservices Decomposition).
