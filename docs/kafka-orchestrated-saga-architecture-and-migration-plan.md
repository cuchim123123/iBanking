# Architectural Assessment & Hardened Migration Plan: Kafka-Based Asynchronous Saga Orchestration

## 1. Executive Summary & Core Objectives

This document establishes the production-grade architectural blueprint for transitioning the iBanking distributed tuition payment workflow from synchronous binary gRPC calls to a **Kafka-Based Asynchronous Command/Reply Orchestrated Saga**.

### Primary Tenets:

1. **Centralized Saga Orchestration**: `Payment Service` remains the authoritative Saga Orchestrator. It owns the distributed state machine (`payment_sagas` in `payment_db`), state transitions, failure recovery, compensation triggers, and auditability.
2. **Asynchronous Command/Reply via Kafka**: Financial operations between `Payment`, `Account`, and `Ledger` services transition from direct RPC to dedicated Kafka command and reply topics.
3. **100% Event-Driven Normal Progression**: Step advancement occurs reactively upon the arrival of Kafka replies. Database polling (`SKIP LOCKED`) is relegated exclusively to a crash-recovery and watchdog safety net.
4. **Anti-Corruption Layer (ACL)**: External University REST contracts and DTOs are strictly isolated from the internal Payment domain models through an explicit ACL.
5. **Strict Boundary Taxonomy**: Cleanly separates **Domain Events** (in-memory), **Integration Commands** (directed instructions via Kafka), **Integration Replies** (directed outcomes via Kafka), and **Integration Events** (public CQRS notifications via Kafka).
6. **Preservation of Non-Negotiable Invariants**: Financial rules `INV-001` (non-negative balance, covered holds), `INV-002` (single settlement per debt), and `INV-003` (balanced double-entry ledger) are enforced by database engine constraints and row-level locks, fully decoupled from Kafka partition ordering.

---

## 2. DDD Bounded Contexts, Layers, and Integration Taxonomy

To prevent contract leakage, event proliferation, and domain corruption, the system enforces a strict taxonomy across four message categories:

```mermaid
flowchart TD
    subgraph Payment_Domain ["Payment Service Domain Model"]
        Aggregate["Payment Aggregate"]
        SagaState["PaymentSaga State Machine"]
        DomEvent["Domain Events (In-Memory Only)"]
    end

    subgraph ACL ["University Anti-Corruption Layer"]
        UnivGateway["University Gateway Adapter"]
        UnivTranslator["University Settlement Translator"]
        UnivDecision["UniversitySettlementDecision (Pure Domain Concept)"]
    end

    subgraph App_Layer ["Application & Outbox Layer"]
        OutboxWriter["Transactional Outbox Writer"]
        InboxReader["Transactional Inbox Reader"]
    end

    subgraph Kafka_Bus ["Kafka Message Infrastructure"]
        CmdTopics["Integration Command Topics<br/>banking.account.commands.v1<br/>banking.ledger.commands.v1"]
        ReplyTopics["Integration Reply Topics<br/>banking.account.replies.v1<br/>banking.ledger.replies.v1"]
        EventTopics["Integration Event Topics (Public CQRS)<br/>banking.payment.events.v1<br/>banking.email.requests.v1"]
    end

    subgraph Participants ["Participant Services"]
        AccSvc["Account Service (account_db)"]
        LedgerSvc["Ledger Service (ledger_db)"]
    end

    subgraph External ["External Universe"]
        UnivREST["External University REST API"]
    end

    %% Mappings
    Aggregate -->|Emits| DomEvent
    DomEvent --> App_Layer
    App_Layer -->|Translates to| CmdTopics
    CmdTopics --> Participants
    Participants -->|Translates to| ReplyTopics
    ReplyTopics --> App_Layer
    App_Layer -->|Reconstitutes & Advances| SagaState
    SagaState -->|Triggers ACL| UnivGateway
    UnivGateway <-->|HTTP REST| UnivREST
    UnivGateway --> UnivTranslator
    UnivTranslator --> UnivDecision
    UnivDecision -->|Feeds| SagaState
    App_Layer -->|Publishes Public Facts| EventTopics
```

### Taxonomy Matrix:

| Concept                 | Purpose & Scope                                                                                                                                                                            | Transport & Lifecycle                                                                                                     | Ownership & Schema                                                                                    |
| :---------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------- |
| **Domain Event**        | An internal fact that occurred within a single Bounded Context (e.g. `PaymentProcessingInitiated`, `HoldPlacedInDomain`).                                                                  | Pure in-memory dispatch (Domain Event Dispatcher / UoW). Zero network transport.                                          | Owned entirely by the Domain Entity. No Kafka, Zod, or JSON serialization decorators.                 |
| **Integration Command** | An asynchronous instruction sent by the Saga Orchestrator to a specific participant requesting a state mutation (e.g. `ReserveFundsCommand`, `CaptureFundsCommand`, `PostJournalCommand`). | Emitted via Transactional Outbox to dedicated Kafka command topics (`banking.*.commands.v1`).                             | Defined in shared integration contract (`@ibanking/contracts`). Addressed to a single target service. |
| **Integration Reply**   | An explicit asynchronous acknowledgment of a command's outcome sent back to the Saga Orchestrator (e.g. `ReserveFundsReply`, `PostJournalReply`).                                          | Emitted via Transactional Outbox to dedicated Kafka reply topics (`banking.*.replies.v1`).                                | Defined in shared integration contract. Read only by the Saga Orchestrator.                           |
| **Integration Event**   | A public notification of a finalized business milestone emitted for all interested downstream subscribers (e.g. `PaymentCapturedEvent`, `ReceiptEmailRequestedEvent`).                     | Emitted via Transactional Outbox to public Kafka event topics (`banking.payment.events.v1`, `banking.email.requests.v1`). | Consumed by CQRS History Projector, Notification Service, SSE Broker. Many-to-many publish-subscribe. |

---

## 3. University Anti-Corruption Layer (ACL) Architecture

### The Problem in Previous Implementations:

External University REST schemas (`Submission`, `requestEnvelope`, `requestFingerprint`, `outcomeEvidence`, `tuitionLookupSchema`) leaked directly into the `Payment` aggregate and orchestrator. If the University altered its HTTP contract or payload shape, internal banking entities required modification.

### The Solution:

Introduce an explicit **University ACL** inside `apps/payment-service`:
`apps/payment-service/src/payment/infrastructure/acl/university/`

```
apps/payment-service/src/payment/infrastructure/acl/university/
├── ports/
│   └── university-gateway.port.ts
├── adapters/
│   └── http-university-gateway.adapter.ts
├── mappers/
│   └── university-settlement.translator.ts
└── models/
    └── university-settlement-decision.model.ts
```

#### 1. Pure Domain Model (`university-settlement-decision.model.ts`):

```typescript
export type SettlementOutcome = 'CONFIRMED' | 'PENDING_ASYNC' | 'DEFINITIVELY_DECLINED';

export interface UniversitySettlementDecision {
  outcome: SettlementOutcome;
  settlementReference?: string;
  declineReason?:
    'OBLIGATION_EXPIRED' | 'OBLIGATION_ALREADY_SETTLED' | 'AMOUNT_MISMATCH' | 'REJECTED_BY_FACULTY';
  acceptUntilDeadline?: Date;
  rawEvidenceHash: string; // Cryptographic hash for audit without leaking external schema
}
```

#### 2. University Settlement Translator (`university-settlement.translator.ts`):

Converts external HTTP/JSON responses (`ACCEPTED`, `QUEUED`, `REJECTED`, `CLOSED`) and external callback payloads into the pure domain concept `UniversitySettlementDecision`.

#### 3. Decoupled University Dispatch Runner (Non-Blocking):

- When `Payment Service` receives `ReserveFundsReply(SUCCESS)`:
  It records reservation success in `payment_sagas` and transitions the step to `DISPATCH_UNIVERSITY`.
  **The Kafka reply consumer commits its offset immediately (<5ms) without calling the University HTTP API.**
- A dedicated asynchronous runner (`UniversityDispatchRunner`) or BullMQ/pg-queue worker picks up the dispatch:
  - Invokes `UniversityGateway.submitPayment()`.
  - Translates the response via `UniversitySettlementTranslator`.
  - If `CONFIRMED`: emits `account.command.capture-funds.v1` via Outbox.
  - If `PENDING_ASYNC` (`QUEUED`): transitions Saga to `AWAIT_UNIVERSITY`.
  - If `DEFINITIVELY_DECLINED`: transitions Saga to `COMPENSATING` and emits `account.command.release-funds.v1` via Outbox.
- If University sends an asynchronous callback (`POST /api/v1/payments/callback`), `UniversityCallbackController` processes it through the ACL and transitions the Saga identically.

---

## 4. End-to-End Orchestrated Flow Architecture

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Customer Browser
    participant Gateway as Nginx API Gateway
    participant PaymentSvc as Payment Service (Orchestrator)
    participant Kafka as Kafka Message Bus
    participant AccSvc as Account Service (Participant)
    participant UnivACL as University ACL
    participant UnivREST as External University REST
    participant LedgerSvc as Ledger Service (Participant)

    %% Step 1: Initiate & Verify OTP
    Note over Customer, PaymentSvc: Step 1: Initiation & Low-Latency OTP Verification (Edge gRPC/REST)
    Customer->>Gateway: POST /api/v1/payments/initiate
    Gateway->>PaymentSvc: Route to payment-service
    PaymentSvc-->>Gateway: 201 Created (PENDING_OTP)
    Customer->>Gateway: POST /api/v1/payments/:id/otp/verify
    Gateway->>PaymentSvc: Verify OTP (Sync gRPC to Verification Service)
    PaymentSvc->>PaymentSvc: OTP Validated. Initialize PaymentSaga in payment_db.
    PaymentSvc-->>Gateway: 200 OK (PROCESSING)

    %% Step 2: Asynchronous Reserve Command
    Note over PaymentSvc, AccSvc: Step 2: Asynchronous Fund Reservation via Kafka
    PaymentSvc->>Kafka: Outbox -> banking.account.commands.v1 (ReserveFundsCmd)
    Note right of PaymentSvc: Saga status: RUNNING, Step: AWAITING_RESERVE_REPLY
    Kafka->>AccSvc: Consume ReserveFundsCmd
    AccSvc->>AccSvc: In account_db: Check consumer_inbox -> Row Lock -> Hold Created
    AccSvc->>Kafka: Outbox -> banking.account.replies.v1 (ReserveFundsReply: SUCCESS)

    %% Step 3: Event-Driven Reaction & University Dispatch
    Note over PaymentSvc, UnivREST: Step 3: Non-Blocking University Dispatch via ACL
    Kafka->>PaymentSvc: Consume ReserveFundsReply (Fast DB update & offset commit)
    PaymentSvc->>UnivACL: Asynchronous Dispatch Trigger
    UnivACL->>UnivREST: PUT /v1/banks/.../tuition-confirmations/:id
    UnivREST-->>UnivACL: 200 OK (outcome: "ACCEPTED", settlementId)
    UnivACL->>PaymentSvc: UniversitySettlementDecision: CONFIRMED

    %% Step 4: Account-First Capture
    Note over PaymentSvc, AccSvc: Step 4: Account-First Capture (Point of No Return)
    PaymentSvc->>Kafka: Outbox -> banking.account.commands.v1 (CaptureFundsCmd)
    Note right of PaymentSvc: Saga status: RUNNING, Step: AWAITING_CAPTURE_REPLY
    Kafka->>AccSvc: Consume CaptureFundsCmd
    AccSvc->>AccSvc: In account_db: Check consumer_inbox -> Hold CAPTURED -> Balance Deducted
    AccSvc->>Kafka: Outbox -> banking.account.replies.v1 (CaptureFundsReply: SUCCESS)

    %% Step 5: Ledger Double-Entry
    Note over PaymentSvc, LedgerSvc: Step 5: Immutable Balanced Journal Posting
    Kafka->>PaymentSvc: Consume CaptureFundsReply
    PaymentSvc->>Kafka: Outbox -> banking.ledger.commands.v1 (PostJournalCmd)
    Note right of PaymentSvc: Saga status: RUNNING, Step: AWAITING_LEDGER_REPLY
    Kafka->>LedgerSvc: Consume PostJournalCmd
    LedgerSvc->>LedgerSvc: In ledger_db: Check consumer_inbox -> Commit Double-Entry (Debit/Credit)
    LedgerSvc->>Kafka: Outbox -> banking.ledger.replies.v1 (PostJournalReply: COMMITTED)

    %% Step 6: Finalization & Public Integration Events
    Note over PaymentSvc, Customer: Step 6: Finalization & Public CQRS Push
    Kafka->>PaymentSvc: Consume PostJournalReply
    PaymentSvc->>PaymentSvc: In payment_db: Status: SUCCEEDED, Saga: COMPLETED.
    PaymentSvc->>Kafka: Outbox -> banking.payment.events.v1 (PaymentCapturedIntegrationEvent)
    PaymentSvc->>Kafka: Outbox -> banking.email.requests.v1 (ReceiptRequestedIntegrationEvent)
    Note over Customer: SSE Consumer pushes live update to browser. Receipt emailed.
```

---

## 5. Rigorous Distributed Correctness & Failure Analysis

### A. Late, Duplicated, and Out-of-Order Command Replies

#### Scenario: Late Reply Arrives After Compensation Started

1. `Payment Service` sends `ReserveFundsCmd` (Command ID: `cmd-01`, Version: `1`).
2. Network timeout occurs (15s). `Payment Service` timeout watchdog marks reservation timed out, transitions Saga to `COMPENSATING`, and issues `ReleaseFundsCmd` (Command ID: `cmd-02`, Version: `2`).
3. Later, the delayed `ReserveFundsReply(SUCCESS)` for `cmd-01` finally arrives from Kafka.

#### The Safeguard:

- Every Saga entity maintains:
  - `_currentStep: SagaStepName`
  - `_expectedReplyCommandId: string | null`
  - `_version: number`
- When `PaymentSagaReplyConsumer` receives a reply:
  - It validates: `reply.commandId === saga.expectedReplyCommandId && reply.sagaStep === saga.currentStep`.
  - In this case, `cmd-01 !== cmd-02`, and the Saga is in `COMPENSATING`.
  - The orchestrator recognizes that a late reservation succeeded after compensation was already initiated.
  - It **drops** the advancement to University, enforces the release command, and persists an audit record.
  - Stale worker detection: If a stale thread attempts to commit, `WHERE id = $id AND version = $version` rejects it (`rowCount === 0`).

---

### B. Ambiguous Outcomes, Orphaned Holds, and Safe Release Proof

#### The Rule of Hold Release:

A fund hold in `Account Service` may **ONLY** be released if one of the following two proofs is established:

1. **Pre-Dispatch Proof**: The payment failed _prior_ to University dispatch (e.g. `revalidateTuition` failed, or `Account Service` returned `INSUFFICIENT_FUNDS`).
2. **Definitive University Rejection/Closure Proof**: The University has explicitly returned an authenticated, definitive `DEFINITIVELY_DECLINED` or `CLOSED` response.

#### Indeterminate Timeout During Reservation:

- If `ReserveFundsCmd` times out without a reply:
  - The Saga **CANNOT** assume no hold was placed.
  - The Saga transitions to `COMPENSATING` and dispatches `ReleaseFundsCmd` for `paymentId`.
  - The obligation guard in `payment_db` remains locked until `ReleaseFundsReply` confirms the reservation is released (or was never created).
  - This strictly eliminates orphaned holds.

#### The Point of No Return (Account-First Capture):

- Once the University confirms `ACCEPTED`, the Saga passes the point of no return:
  - `CaptureFundsCmd` is dispatched.
  - If `Account Service` crashes or experiences network partitions, `CaptureFundsCmd` is **retried forward** indefinitely until acknowledged.
  - It can **NEVER** be compensated with a release.
  - If an account hold were released after University acceptance, the student would receive credit for tuition while keeping their money—causing an unrecoverable bank loss.

---

### C. Prolonged or Permanent Ledger Unavailability

#### Failure Scenario:

- `Account Service` captured funds.
- `Payment Service` dispatches `PostJournalCmd` to `banking.ledger.commands.v1`.
- `Ledger Service` is completely down (corrupted database, hardware outage for 6 hours).

#### Guarantees and Invariants:

1. **Payment Status**: The payment remains in `PROCESSING` with sub-step `AWAITING_LEDGER_REPLY`. It is **never** marked `SUCCEEDED` until Ledger commits.
2. **Hold Security**: Account funds remain captured. No reversal is initiated.
3. **Automated Forward Recovery**: `SagaTimeoutWatchdog` redelivers `PostJournalCmd` with exponential backoff and jitter.
4. **Reconciliation Escalation (`ACCOUNTING_LAG_ALERT`)**:
   - The independent `Reconciliation Service` audits accounting lag:
     $$\text{Capture Time} < \text{NOW}() - 60\text{ seconds} \quad \text{AND} \quad \text{Journal Entry Missing}$$
   - Generates a high-severity `ReconciliationDiscrepancy` for operational alerting without stopping the automated forward recovery.
   - Once Ledger Service is restored, the next redelivery posts the journal, emits `PostJournalReply`, and completes the Saga.

---

### D. Stable Command Identity, Inbox/Outbox & Safe Kafka Offset Commits

#### Idempotent Processing at Participants (`Account Service`, `Ledger Service`):

Each incoming command is processed in a single ACID transaction:

```sql
-- 1. Check & Insert Inbox
INSERT INTO consumer_inbox (consumer_name, event_id, event_type, processed_at)
VALUES ($consumerName, $commandId, $commandType, clock_timestamp())
ON CONFLICT (consumer_name, event_id) DO NOTHING;

-- 2. Domain Operation Execution (Only if Inbox inserted 1 row)
-- If Inbox conflict (already processed):
-- Fetch previously recorded result from account_operations or journals.

-- 3. Emit Reply to Outbox
INSERT INTO account_outbox_events (id, aggregate_type, aggregate_id, event_type, topic, partition_key, payload)
VALUES (uuidv7(), 'Account', $accountId, 'account.reply.reserve-funds.v1', 'banking.account.replies.v1', $paymentId, $replyPayload);
```

#### Safe Kafka Offset Commit Pattern:

1. Worker receives Kafka message.
2. Worker opens local DB transaction (Inbox + Domain Mutation + Outbox Reply).
3. DB transaction commits.
4. Worker commits Kafka offset to the broker.

- **If DB transaction fails**: Offset is not committed; Kafka redelivers to next worker; Inbox prevents duplicate execution.
- **If Worker crashes after DB commit but before Kafka offset commit**: Redelivered message hits `consumer_inbox` conflict, re-reads existing outbox reply, safely commits Kafka offset.

---

### E. Independent CDC / Outbox Publishing for Logical Databases

Because `account_db`, `payment_db`, and `ledger_db` are isolated logical PostgreSQL databases, PostgreSQL logical replication slots (`pgoutput`) operate per database:

1. **Production Deployment (Debezium Connect)**:
   Three dedicated Debezium connectors:
   - `ibanking-payment-outbox-connector` (watches `payment_db.payment_outbox_events`)
   - `ibanking-account-outbox-connector` (watches `account_db.account_outbox_events`)
   - `ibanking-ledger-outbox-connector` (watches `ledger_db.ledger_outbox_events`)
2. **Local Development & Integration Test Harness**:
   A lightweight, transactional outbox publisher worker (`OutboxRelayRunner`) colocated in each service runtime that reads pending outbox rows via `SELECT ... FOR UPDATE SKIP LOCKED`, dispatches to Kafka via `@confluentinc/kafka-javascript`, and deletes/marks published rows.

---

### F. Database-Enforced Financial Invariants Independent of Kafka

No matter how Kafka behaves (message drops, partition rebalances, out-of-order deliveries), financial invariants are safeguarded by PostgreSQL engine constraints:

1. **`INV-001` (Balance $\ge 0$, Holds Covered)**:
   - `accounts.posted_balance_vnd >= 0` check constraint.
   - `accounts.reserved_vnd <= accounts.posted_balance_vnd` check constraint.
   - `SELECT ... FOR UPDATE` row locks inside `ReserveFunds` and `CaptureReservation`.
2. **`INV-002` (Single Settlement per Tuition Obligation)**:
   - `obligation_guards.obligation_id` PRIMARY KEY unique constraint in `payment_db`.
3. **`INV-003` (Balanced Double-Entry Ledger)**:
   - `verify_journal_balanced()` trigger on `ledger_db.journal_entries`. Aborts any transaction where $\sum \text{signed\_amount\_vnd} \ne 0$.

---

## 6. Concrete Message Schemas & Contracts

### A. Topic Naming Conventions

- Commands: `banking.<domain>.commands.v1`
- Replies: `banking.<domain>.replies.v1`
- Public Events: `banking.<domain>.events.v1`

### B. Command Envelopes (`packages/contracts/saga-commands.ts`)

```typescript
import { z } from 'zod';

export const sagaCommandEnvelopeSchema = z.strictObject({
  commandId: z.string().uuid(),
  correlationId: z.string().uuid(), // paymentId
  sagaId: z.string().uuid(),
  sagaStep: z.enum(['RESERVE', 'CAPTURE', 'RELEASE', 'POST_LEDGER']),
  commandType: z.string(),
  timestamp: z.string().datetime(),
  payload: z.record(z.unknown()),
});

export const sagaReplyEnvelopeSchema = z.strictObject({
  replyId: z.string().uuid(),
  commandId: z.string().uuid(),
  correlationId: z.string().uuid(),
  sagaStep: z.enum(['RESERVE', 'CAPTURE', 'RELEASE', 'POST_LEDGER']),
  replyType: z.string(),
  status: z.enum(['SUCCESS', 'FAILED', 'REJECTED']),
  code: z.string().optional(),
  timestamp: z.string().datetime(),
  payload: z.record(z.unknown()),
});
```

---

## 7. Migration Sequence & Verification Gates

```mermaid
graph TD
    M1["1. Contracts & ACL Specification<br/>- saga-commands.ts schemas<br/>- University ACL ports & mappers"] --> M2["2. Participant Inbox/Outbox Consumers<br/>- AccountCommandConsumer<br/>- LedgerCommandConsumer"]
    M2 --> M3["3. Payment Saga Orchestrator Refactor<br/>- Outbox command emission<br/>- PaymentSagaReplyConsumer<br/>- Non-blocking University Dispatch Runner"]
    M3 --> M4["4. Watchdog & Recovery Engine<br/>- Unack command detector<br/>- Safe lease fencing"]
    M4 --> M5["5. Distributed Integration Tests<br/>- tests/distributed-kafka-saga.spec.ts<br/>- Chaos & fault-injection tests"]
    M5 --> M6["6. ADR-0010 & Documentation Finalization"]
```

### Verification Quality Gates Before Completion:

1. `pnpm lint`: 0 errors.
2. `pnpm typecheck`: 0 errors across all 12 projects.
3. `pnpm test:unit`: 100% passing tests.
4. `tests/distributed-kafka-saga.spec.ts`: Passes all distributed fault-injection tests (late replies, participant crash, out-of-order messages, and ledger forward recovery).
