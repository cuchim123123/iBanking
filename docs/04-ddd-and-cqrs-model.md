# 04 — DDD Domain Model and Code-Level CQRS

## 1. Modeling and ownership

iBanking decomposes into validated Bounded Contexts aligned to microservice and database ownership:

- **Account & Customer (`account-service`, `account_db`)**: `Customer` owns authentication credentials, RBAC role, and email; `Account` is the transactional consistency root owning `FundReservation` (at most one active hold per `(accountId, paymentId)`) and emitting immutable `AccountOperation` audit records alongside balance updates (`INV-001`).
- **Verification (`verification-service`, `verification_db`)**: Owns `OtpChallenge` (`INV-006`: globally unique active code, 5-minute max TTL, single-use, bounded failed attempts).
- **Payment Orchestration (`payment-service`, `payment_db`)**: Separates two aggregates within shared local UoW boundaries: `Payment` (commercial payment intent, terms snapshot, status lifecycle) and `PaymentSaga` (claim-token fenced distributed workflow state & step log).
- **Accounting Ledger (`ledger-service`, `ledger_db`)**: `Journal` is the single aggregate root owning balanced debit/credit `JournalEntry` legs (`INV-003`), referencing read-only `LedgerAccount` chart definitions.
- **Notification (`notification-service`, `notification_db`)**: `EmailDelivery` tracks OTP/receipt SMTP delivery state deduplicated by `dedupeKey`.
- **Reconciliation (`reconciliation-service`, `reconciliation_db`)**: `Discrepancy` tracks unresolved accounting lag, orphan holds, and settlement mismatches; `ReconciliationPageRecord`, `settlement_quarantine`, `reconciliation_cursors`, and `work_redrives` are non-aggregate operational audit records.
- **History Projection & SSE (`history-projection-service`, MongoDB `rs0`)**: Read-only CQRS projection consuming the **4 Banking Kafka topics** (`banking.payment.events.v1`, `banking.customer.events.v1`, `banking.email.requests.v1`, `banking.email.events.v1`), verified by per-payer `payer_projection_watermarks` with authoritative gRPC fallback to `payment-service` / `account-service`.
- **University Tuition (`tuition`, `tuition-db`)**: Owns three distinct aggregates coordinated atomically inside `tuition-db` transactions when deciding settlement: `TuitionObligation` (`OPEN`/`PAID`, optimistic fee version), `ConfirmationOperation` (gateway operation idempotency/outcome), and `Settlement` (`INV-002` partial unique constraint on `ACCEPTED` obligation). `tuition.work`, `tuition.work_redrives`, and `student_snapshots` (ACL cache) are non-aggregate operational/projection tables.
- **Student Directory (`student`, `student-db`)**: Owns canonical `Student` identity and enrollment profile.

## 3. Validated Aggregate Roots, Child Entities, and Technical Records

| Object                                 | Layer / Role                      | Owning Aggregate / Context    | Identity                                   | Core Invariants                                                                                                    |
| -------------------------------------- | --------------------------------- | ----------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `Customer`                             | Entity / AR                       | `account-service`             | `customerId` (`UUID`)                      | Credential hash, RBAC role (`CUSTOMER`/`ADMIN`), monotonic profile version                                         |
| `Account`                              | Entity / AR                       | `account-service`             | `accountId` (`UUID`)                       | `INV-001` nonnegative posted/available balances; coordinates child holds                                           |
| `FundReservation`                      | Child Entity (owned by `Account`) | `account-service` (`Account`) | `reservationId` (`(accountId, paymentId)`) | `RESERVED -> CAPTURED                                                                                              | RELEASED`; covered by `Account.availableBalance` |
| `AccountOperation`                     | Immutable Audit Record            | `account-service` (`Account`) | `operationId` (`UUID`)                     | Positive `Money` delta (`> 0n`); append-only movement trace                                                        |
| `OtpChallenge`                         | Entity / AR                       | `verification-service`        | `challengeId` (`UUID`)                     | `INV-006` globally unique active code, single-use, <= 5m TTL, max attempts                                         |
| `Payment`                              | Entity / AR                       | `payment-service`             | `paymentId` (`UUID`)                       | One payer, target obligation, pinned VND amount, monotonic `PaymentState` transitions                              |
| `PaymentSaga`                          | Entity / AR (+ `PaymentSagaStep`) | `payment-service`             | `sagaId` (`UUID`)                          | Step sequence `AWAITING_OTP -> RESERVE_FUNDS -> SETTLE_TUITION -> CAPTURE_FUNDS -> POST_LEDGER`, claim-token lease |
| `Journal`                              | Entity / AR (owns `JournalEntry`) | `ledger-service`              | `journalId` (`UUID`)                       | `INV-003` balanced debits == credits, idempotency per `paymentId`, immutable legs                                  |
| `EmailDelivery`                        | Entity / AR                       | `notification-service`        | `deliveryId` (`UUID`)                      | Dedupe by `dedupeKey`, monotonic `PENDING -> SENT                                                                  | FAILED` SMTP state                               |
| `Discrepancy`                          | Entity / AR                       | `reconciliation-service`      | `discrepancyId` (`UUID`)                   | One unresolved alert per `(paymentId, discrepancyType)`, deterministic resolution                                  |
| `TuitionObligation`                    | Entity / AR                       | `tuition`                     | `obligationId`                             | Positive VND fee, monotonic `version`, `OPEN -> PAID`                                                              |
| `ConfirmationOperation`                | Entity / AR                       | `tuition`                     | `(bankId, paymentId)`                      | Idempotent PUT fingerprint check, `QUEUED -> ACCEPTED                                                              | REJECTED`                                        |
| `Settlement`                           | Entity / AR                       | `tuition`                     | `settlementId` (`UUID`)                    | `INV-002` at most one `ACCEPTED` settlement per `obligationId`                                                     |
| `Student`                              | Entity / AR                       | `student-management`          | `mssv`                                     | Canonical normalized student ID, profile version, enrollment status                                                |
| Inbox / Outbox / Guards / Work / Views | Technical Coordination Records    | Respective services           | Table PK / topic key                       | Durable delivery, fencing, read projection, audit checkpoints (not DDD aggregates)                                 |

## 4. Value Objects — start small

**Priority VOs:**

- `Money`: integer VND amount and currency identity; exact comparison/arithmetic; no float.
- `StudentId`: MSSV validation (`1..64` non-whitespace characters), trimmed and normalized to uppercase for comparisons and lookups.
- `EmailAddress`: normalized email with validation (careful about lowercasing local parts; define policy).
- `AccountNumber`: only if account number format has business meaning; otherwise use typed `WalletId`.
- `IdempotencyKey`: bounded-length nonempty key associated with authenticated payer + request fingerprint.
- `OtpCodeVerifier`: protected verifier representation, not raw OTP persisted in domain entity.
- `PaymentId`, `InvoiceId`, `UserId`, `WalletId`: typed IDs as small wrappers or branded types, not all necessarily full VO classes.

**Not VOs:** `PaymentStatus` and `InvoiceStatus` can be enums/unions; `Payment` and `Wallet` are entities with identity; a raw JWT or plaintext password must not leak into domain objects.

## 5. Application use-case catalog (CQRS)

| Command                         | Target  | Business responsibility                                                                                                                             |
| ------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LoginCommand`                  | Banking | Authenticate credentials and create an access token through a dedicated application command handler.                                                |
| `InitiateTuitionPaymentCommand` | Banking | Validate authenticated payer + authoritative invoice, idempotent create payment and OTP issuance intent.                                            |
| `VerifyPaymentOtpCommand`       | Banking | Consume OTP, authorize durable processing and return the status URL. This is **one use case**, not nested independently committed command handlers. |

| Query                    | Target             | Business responsibility                            |
| ------------------------ | ------------------ | -------------------------------------------------- |
| `GetMyProfileQuery`      | Banking            | Read identity/contact details.                     |
| `GetStudentQuery`        | University Tuition | MSSV lookup.                                       |
| `GetTuitionInvoiceQuery` | University Tuition | Canonical unpaid/paid invoice and amount.          |
| `GetWalletBalanceQuery`  | Banking            | Current available balance for authenticated payer. |
| `GetPaymentQuery`        | Banking            | Authoritative final/pending state.                 |
| `ListMyPaymentsQuery`    | Banking            | Authorized history.                                |

Optional commands such as provision invoice/seed users are **internal setup workflows**, not necessarily public endpoints. Banking work handlers coordinate holds, capture and release. University owns admission, acceptance and closure. Each transition uses a local Unit of Work.

## 6. Domain policy examples (no I/O)

```typescript
export type PaymentEligibility =
  { ok: true } | { ok: false; code: 'INVOICE_PAID' | 'INVALID_AMOUNT' | 'INSUFFICIENT_FUNDS' };

export function evaluatePaymentEligibility(input: {
  invoiceUnpaid: boolean;
  amountVnd: bigint;
  availableBalanceVnd: bigint;
}): PaymentEligibility {
  if (!input.invoiceUnpaid) return { ok: false, code: 'INVOICE_PAID' };
  if (input.amountVnd <= 0n) return { ok: false, code: 'INVALID_AMOUNT' };
  if (input.availableBalanceVnd < input.amountVnd) {
    return { ok: false, code: 'INSUFFICIENT_FUNDS' };
  }
  return { ok: true };
}
```

This pure policy improves clarity, **but database conditional updates must still enforce the same invariants under race**. A preflight domain check is never an alternative to DB concurrency protection.

## 7. Ports and adapters

Banking command handlers coordinate local Units of Work through account, payment, hold, guard, journal, idempotency and outbox ports. University command handlers coordinate obligation and operation outcome ports. Banking calls University through an application integration port outside local transactions. Query handlers call separate application read ports. Infrastructure DAOs project DTOs from each system's own database. Configuration and adapter wiring belong at the composition root.

## 8. Dependency rule

```text
presentation/transport  -> application/use cases -> domain
          \                    |                  ^
           \                   v                  |
            -------> infrastructure adapters ----+
```

This arrow represents _code dependency_, not runtime control flow. Infrastructure implements interfaces that application/domain declare. NestJS composition root wires it together; domain never imports `@nestjs/*`.

## 9. Testing by layer

- Domain unit tests: VOs, aggregate transitions, pure policies.
- Application tests: handlers with mocked ports to verify sequencing and error mapping.
- Persistence integration tests: real PostgreSQL transactions, lock/retry/constraint behavior.
- API contract tests: validation/auth/status code.
- E2E tests: actual networked services and database + email stub.

## 10. Behavioral State, Strategy & Registry Patterns Across Services

Following the 2026-11-23 codebase-wide Clean Architecture / DDD refactoring:

- **Thin Inbound Adapters**: Kafka consumers (`AccountCommandConsumer`, `LedgerCommandConsumer`, `PaymentSagaReplyConsumer`, `VerificationEventConsumer`), gRPC controllers (`AccountGrpcController`, `LedgerGrpcController`, `PaymentGrpcController`, `VerificationGrpcController`), and HTTP controllers (`CustomerController`, `CustomerAdminController`, `ReconciliationController`, `SseController`, `ConfirmationController`) perform only transport parsing, auth/Zod validation, error mapping, and single-call Command/Query handler delegation. Transactional UoW, inbox deduplication, payload hash checks, cached-reply outbox replay, and rate limiting live inside application handlers/guards or transport writers (`SseHttpStreamSession`, `LoginRateLimiter`).
- **State Pattern**:
  - `Payment` (`apps/payment-service`): `resolvePaymentState` delegates lifecycle behavior across `PendingOtpPaymentState`, `ProcessingPaymentState`, `AwaitingUniversityPaymentState`, `SucceededPaymentState`, `FailedPaymentState`, and `ExpiredPaymentState`, preventing invalid or duplicate terminal transitions (`FAILED -> FAILED`, `EXPIRED -> FAILED`, mutations on `SUCCEEDED`) and recording `completedAt` deterministically in memory.
  - `ConfirmationOperation` (`apps/tuition`): Delegates lifecycle decisions between `QueuedConfirmationState` and `TerminalConfirmationState`.
- **Registries & Strategies**:
  - `PaymentSagaOrchestrator` (`stepRegistry: ReadonlyMap<SagaStepName, SagaStepHandler>`), `ProcessAccountSagaCommandHandler`, and `ProcessSagaReplyHandler` replace large multi-branch switch dispatchers with declarative registries.
  - `ProcessEmailJobHandler` separates 3-phase SMTP delivery orchestration by event kind via `EmailDispatchStrategy`, paired with `EmailRetryAndDlqPolicy`.
  - `CqrsPaymentStatusRouter`, `CqrsPaymentTimelineRouter`, and `CqrsPaymentHistoryRouter` share `READ_ROUTING_STRATEGIES` keyed by `ReadModelMode` (`read_with_watermark_fallback` vs `authoritative_fallback_only`), and `MongoPaymentProjectionRepository` delegates pure Banking/Email state projection to `applyPaymentOrEmailEventToCase`. Rate limiting uses `LoginRateLimiterPort` (`RedisLoginRateLimiterAdapter` in production, fallback `LoginRateLimiter`) and `OtpRateLimiterPort` (`RedisOtpRateLimiterAdapter`).
- **Pure Domain Policies & VOs**: `Money` (`bigint` VND) eliminates primitive obsession in both `account-service` and `payment-service`, while `reconciliation.policies.ts` isolates terminal matching, accounting lag, and orphan hold rules from RPC/persistence handlers.
