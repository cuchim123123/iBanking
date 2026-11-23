# 04 — DDD Domain Model and Code-Level CQRS

## 1. Modeling and ownership

Banking owns Customer, Account, Hold, Payment, OTP, double-entry Journal, EmailDelivery, and payment workflow. Under the current baseline, University Tuition owns Student and TuitionObligation; under the approved **Enterprise Scale-Out Target ([ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md))**, **Student Management** owns the canonical `Student` aggregate in `student-db` while **Tuition Management** owns `TuitionObligation`, `ConfirmationOperation`, `Settlement`, and a replicated read-only `StudentDirectorySnapshot` (`tuition-db`). Banking authorization, hold, capture, and release transitions each coordinate a local Unit of Work (`banking-db`). Tuition confirmation uses its own Unit of Work (`tuition-db`) with zero runtime settlement dependency on Student Management. Domain code remains pure TypeScript. Separate CQRS Query handlers call application-defined read ports (`PaymentHistoryReadPort`) backed by either PostgreSQL DAOs or the consolidated **MongoDB Replica Set (`rs0`) `payment_history_cases` Read Model** with automatic `payer_watermarks`-verified fallback to `banking-db`.

## 3. Entities and proposed aggregate roots

| Object           | Kind                              | Identity           | Invariants/behavior                                                     |
| ---------------- | --------------------------------- | ------------------ | ----------------------------------------------------------------------- |
| `User`           | Entity / AR                       | `userId`           | Credential/profile state, authenticated identity                        |
| `Student`        | Entity / AR                       | `studentId` (MSSV) | Student existence and immutable record ID                               |
| `TuitionInvoice` | Entity / AR                       | `invoiceId`        | Full payable amount, `UNPAID/PAID`, at most one successful payment      |
| `Wallet`         | Entity / AR                       | `walletId`         | Nonnegative available balance, specific owner                           |
| `Payment`        | Entity / AR                       | `paymentId`        | One payer, one target invoice, amount snapshot, valid state transitions |
| `OtpChallenge`   | Entity (may belong to Payment AR) | `challengeId`      | One payment binding, expiry, attempt policy, one-time successful use    |
| `LedgerEntry`    | Immutable record/entity           | `ledgerEntryId`    | Exactly one debit per successful payment; durable audit                 |
| `FundsHold`      | Entity                            | `paymentId`        | One reservation with terminal capture or release                        |
| `OutboxEvent`    | Integration persistence record    | `eventId`          | Durable publish intent, versioned payload                               |

Modeling an OTP challenge _inside_ Payment or as a separate aggregate is an implementation decision. Whichever is chosen, verification and settlement must be atomic where required.

The Banking authorization slice models challenge state inside the `Payment` aggregate. The command handler tells it to verify the OTP using the match result and PostgreSQL time obtained after locking. The authorization Unit of Work commits the aggregate changes, idempotency response, and revalidation work together. Post-authorization revalidation tells `Payment` to check the current University obligation against the pinned tuition terms. The Banking reservation transaction still enforces the obligation guard and conditional balance update.

`PaymentInitiation` owns the initiation eligibility rules. The locked `Payment` decides whether a hold can be placed, pins its University request, and evaluates terminal evidence, including replay and capture or release. Callback, inquiry and reconciliation submit the same finalization command. Its Unit of Work locks and loads the aggregate, records callback deduplication, and persists the transition, journal, work and quarantine through transaction-scoped ports.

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
  - `CqrsPaymentStatusRouter`, `CqrsPaymentTimelineRouter`, and `CqrsPaymentHistoryRouter` share `READ_ROUTING_STRATEGIES` keyed by `ReadModelMode` (`read_with_watermark_fallback` vs `authoritative_fallback_only`), and `MongoPaymentProjectionRepository` delegates pure Banking/Email state projection to `applyPaymentOrEmailEventToCase`.
- **Pure Domain Policies & VOs**: `Money` (`bigint` VND) eliminates primitive obsession in both `account-service` and `payment-service`, while `reconciliation.policies.ts` isolates terminal matching, accounting lag, and orphan hold rules from RPC/persistence handlers.
