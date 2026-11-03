# 04 — DDD Domain Model and Code-Level CQRS

## 1. Modeling philosophy

Apply **tactical DDD selectively**, not ceremony for its own sake. An Aggregate defines an invariant boundary within a bounded context; it does not imply that arbitrary unrelated aggregates can be persisted atomically only via separate database transactions. The financial settlement use case is a *single application-level Unit of Work* covering multiple aggregate rows in one database transaction. Domain classes are pure and do not use NestJS, ORM, HTTP or `process.env`.

CQRS in this project means **separate command/query use-case handlers** with a shared authoritative database. It does NOT mean event sourcing, separate read database, Kafka projections or eventual consistency.

## 2. Context map / ownership

| Context | Key model | Owner | Integration |
|---|---|---|---|
| Identity | `User`, `Credentials`, `EmailAddress` | Identity Service | `/auth/login`, `/users/me` |
| Academic Directory | `Student`, `StudentId` | Academic Directory | `/students/{studentId}` |
| Tuition Billing / Payment | `TuitionInvoice`, `Wallet`, `Payment`, `OtpChallenge`, `LedgerEntry` | Payment Service | invoice lookup, initiation, verification and history |
| Notification | `NotificationDelivery` | Notification Service | OTP request, `PaymentSucceeded` event |

**Do not share mutable entity definitions between services.** Contracts share primitives/schemas, not ORM models or application handlers.

## 3. Entities and proposed aggregate roots

| Object | Kind | Identity | Invariants/behavior |
|---|---|---|---|
| `User` | Entity / AR | `userId` | Credential/profile state, authenticated identity |
| `Student` | Entity / AR | `studentId` (MSSV) | Student existence and immutable record ID |
| `TuitionInvoice` | Entity / AR | `invoiceId` | Full payable amount, `UNPAID/PAID`, at most one successful payment |
| `Wallet` | Entity / AR | `walletId` | Nonnegative available balance, specific owner |
| `Payment` | Entity / AR | `paymentId` | One payer, one target invoice, amount snapshot, valid state transitions |
| `OtpChallenge` | Entity (may belong to Payment AR) | `challengeId` | One payment binding, expiry, attempt policy, one-time successful use |
| `LedgerEntry` | Immutable record/entity | `ledgerEntryId` | Exactly one debit per successful payment; durable audit |
| `NotificationDelivery` | Entity / AR | `deliveryId` | Unique intent, attempt count/status/error; no money mutations |
| `OutboxEvent` | Integration persistence record | `eventId` | Durable publish intent, versioned payload |

Modeling an OTP challenge *inside* Payment or as a separate aggregate is an implementation decision. Whichever is chosen, verification and settlement must be atomic where required.

## 4. Value Objects — start small

**Priority VOs:**

- `Money`: integer VND amount and currency identity; exact comparison/arithmetic; no float.
- `StudentId`: MSSV normalization/validation; actual format to be confirmed.
- `EmailAddress`: normalized email with validation (careful about lowercasing local parts; define policy).
- `AccountNumber`: only if account number format has business meaning; otherwise use typed `WalletId`.
- `IdempotencyKey`: bounded-length nonempty key associated with authenticated payer + request fingerprint.
- `OtpCodeVerifier`: protected verifier representation, not raw OTP persisted in domain entity.
- `PaymentId`, `InvoiceId`, `UserId`, `WalletId`: typed IDs as small wrappers or branded types, not all necessarily full VO classes.

**Not VOs:** `PaymentStatus` and `InvoiceStatus` can be enums/unions; `Payment` and `Wallet` are entities with identity; a raw JWT or plaintext password must not leak into domain objects.

## 5. Application use-case catalog (CQRS)

| Command | Target | Business responsibility |
|---|---|---|
| `LoginCommand` | Identity | Authenticate credentials and create an access token through a dedicated application command handler. |
| `InitiateTuitionPaymentCommand` | Payment | Validate authenticated payer + authoritative invoice, idempotent create payment and OTP issuance intent. |
| `VerifyPaymentOtpCommand` | Payment | Verify OTP, execute final atomic settlement, return authoritative status. This is **one use case**, not nested independently committed command handlers. |
| `ResendPaymentOtpCommand` | Payment | Rotate challenge safely with rate limits and delivery tracking (recommended extension). |
| `GetMyProfileQuery` | Identity | Read identity/contact details. |
| `GetStudentQuery` | Academic Directory | MSSV lookup. |
| `GetTuitionInvoiceQuery` | Payment | Canonical unpaid/paid invoice and amount. |
| `GetWalletBalanceQuery` | Payment | Current available balance for authenticated payer. |
| `GetPaymentQuery` | Payment | Authoritative final/pending state. |
| `ListMyPaymentsQuery` | Payment | Authorized history. |

Optional commands such as provision invoice/seed users are **internal setup workflows**, not necessarily public endpoints. Avoid placing `DebitWalletCommand` or `MarkInvoicePaidCommand` on a bus if they independently commit and break atomicity.

## 6. Domain policy examples (no I/O)

```typescript
export type PaymentEligibility =
  | { ok: true }
  | { ok: false; code: 'INVOICE_PAID' | 'INVALID_AMOUNT' | 'INSUFFICIENT_FUNDS' };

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

Ports belong in **application** (or domain for repository abstractions essential to domain modeling), never infrastructure. Examples:

```typescript
export interface PaymentUnitOfWorkPort {
  execute<T>(work: (tx: PaymentTransactionPort) => Promise<T>): Promise<T>;
}

export interface PaymentTransactionPort {
  claimUnpaidInvoice(invoiceId: string, paymentId: string): Promise<boolean>;
  debitWalletIfSufficient(walletId: string, amountVnd: bigint, paymentId: string): Promise<boolean>;
  recordLedgerDebit(data: LedgerDebitInput): Promise<void>;
  markPaymentSucceeded(paymentId: string): Promise<void>;
  appendOutbox(event: PaymentSucceededV1): Promise<void>;
}
```

These are **illustrative signatures**. Do not blindly copy into production without addressing authentication, canonical invoice amount, OTP guard, ordering, error handling, duplicate decisions and transaction ownership.

Inbound adapters: REST controllers and broker consumers. Outbound adapters: PostgreSQL repositories, JWT/hash services, mail provider, message broker publisher, internal REST client, clock, secure RNG. Domain does not call any of them.

## 8. Dependency rule

```text
presentation/transport  -> application/use cases -> domain
          \                    |                  ^
           \                   v                  |
            -------> infrastructure adapters ----+
```

This arrow represents *code dependency*, not runtime control flow. Infrastructure implements interfaces that application/domain declare. NestJS composition root wires it together; domain never imports `@nestjs/*`.

## 9. Testing by layer

- Domain unit tests: VOs, aggregate transitions, pure policies.
- Application tests: handlers with mocked ports to verify sequencing and error mapping.
- Persistence integration tests: real PostgreSQL transactions, lock/retry/constraint behavior.
- API contract tests: validation/auth/status code.
- E2E tests: actual networked services and database + email stub.
