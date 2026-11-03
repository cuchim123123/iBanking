# 07 — Persistence, ACID Settlement, and Concurrency Strategy

**Design gate:** The following assumes approved decision `D-03`: Financial Core owns wallet, canonical tuition invoice status, payment history and ledger **inside one PostgreSQL transaction domain**. If that decision changes, redesign this document before coding.

## 1. Proposed relational schema (conceptual)

`identity_db` (owned by Identity Service):
- `users(id PK, username UNIQUE, password_hash, full_name, phone, email, created_at, ...)`

`student_db` (owned by Academic Directory):
- `students(student_id PK, full_name, ...)`

`financial_db` (owned by Payment Service):
- `wallets(id PK, user_id UNIQUE, balance_vnd BIGINT NOT NULL CHECK(balance_vnd >= 0), version, ...)`
- `tuition_invoices(id PK, student_id, amount_vnd BIGINT NOT NULL CHECK(amount_vnd > 0), status, paid_by_payment_id UNIQUE NULL, issued_version, ...)`
- `payments(id PK, payer_user_id, wallet_id FK, invoice_id FK, amount_vnd BIGINT, status, idempotency_key, request_fingerprint, created_at, completed_at, ...)`
- `otp_challenges(id PK, payment_id FK, code_fingerprint, status, expires_at, consumed_at, failed_attempts, created_at, ...)`
- `ledger_entries(id PK, wallet_id FK, payment_id FK, entry_type, amount_vnd, balance_after_vnd?, created_at, ...)`
- `outbox_events(event_id PK, event_type, schema_version, aggregate_id, payload, status, attempts, created_at, published_at, ...)` (if async receipt chosen)

`notification_db`:
- `notification_deliveries(id PK, external_event_id UNIQUE NULL, payment_id, channel, status, attempts, last_error_redacted, sent_at, ...)`.

**Constraints needed (review after D-01/D-03):**
- `UNIQUE (payer_user_id, operation_type, idempotency_key)` scoped consistently; or separate idempotency table.
- `UNIQUE (ledger_entries.payment_id, ledger_entries.entry_type)` for the one debit operation.
- `UNIQUE (tuition_invoices.paid_by_payment_id)` is supplemental; the **invoice row state transition** is what prevents two payments for one invoice.
- `CHECK (amount_vnd > 0)` for positive invoice/debit amounts; valid statuses via DB CHECK/enum.
- `UNIQUE` **active OTP code fingerprint** across payments enforced atomically at DB level, with expired challenges transitioned out of active status before reuse (see OTP design).
- DB foreign keys only **within** same database; cross-service `userId` and `studentId` are opaque references checked through their APIs/seeding process.

## 2. Financial invariants and SQL core

### Claim an unpaid invoice (concurrent different wallets)

```sql
UPDATE tuition_invoices
SET status = 'PAID', paid_by_payment_id = $2
WHERE id = $1 AND status = 'UNPAID'
RETURNING id, amount_vnd;
```

Exactly one racing transaction can successfully perform the conditional state transition for the same invoice. Others wait on the row lock and, after commit, see no matching `UNPAID` row.

### Debit wallet if balance sufficient (concurrent same wallet)

```sql
UPDATE wallets
SET balance_vnd = balance_vnd - $2
WHERE id = $1 AND balance_vnd >= $2
RETURNING balance_vnd;
```

PostgreSQL `UPDATE` acquires a row lock and rechecks the conditional predicate as necessary under normal `READ COMMITTED` behavior. This is a correct **atomic conditional update**, not lock-free concurrency.

If wallet update returns zero rows, **roll back the invoice PAID update in the same transaction**; no partial charge or paid status may remain.

## 3. Finalization transaction — logical algorithm

```text
(Precondition: authenticated payer, durable payment+OTP, canonical invoice)
BEGIN TRANSACTION
  1. Lock/read payment and current OTP challenge; verify payer, status,
     OTP binding, server time, code verifier, and attempts policy.
  2. Guard against duplicate finalized requests/idempotency conflict.
  3. Atomically claim invoice if UNPAID and assert amount/version matches payment.
  4. Atomically decrement payer wallet iff sufficient balance.
  5. Append unique debit ledger entry and finalize payment as SUCCEEDED.
  6. Consume OTP exactly once (within same transaction).
  7. Append PaymentSucceeded event to outbox (if enabled).
COMMIT
Return persisted authoritative payment result.
```

**Rollback required on any failure** in steps 3–7. Do not publish event, email receipt or make external HTTP calls *inside* this financial transaction. If a business precondition fails and policy requires a terminal FAILED record, use a clearly defined separate failure-recording transaction *after rollback*, or a carefully designed savepoint flow; do not commit partial `PAID`/debit effects. The OTP failure-consumption policy is open `D-04`.

Persisting `PROCESSING` before entering this transaction may leave stuck records after crash; don't add it casually. A request can be in-flight without durable `PROCESSING`; the final state is checked by `GET /payments/{id}`.

## 4. Deadlock and isolation considerations

- Use a consistent lock/update order for settlement (`Payment/OTP` → `Invoice` → `Wallet` → `Ledger`); document any other flow that touches these rows.
- `READ COMMITTED` is a plausible baseline because conditional updates guard the specified invariants. Don't claim isolation alone prevents every anomaly.
- If PostgreSQL reports deadlock or serialization conflict, roll back and apply bounded retry at the **whole use-case transaction** boundary, preserving idempotency. Distinguish retriable DB errors from lack-of-funds business failures.
- Prefer `SELECT ... FOR UPDATE` when verifying coupled mutable Payment/OTP state; use atomic `UPDATE ... WHERE ... RETURNING` for wallet and invoice. It is valid to combine explicit locks and atomic updates based on their role.
- Avoid remote network calls or waiting for email while holding DB locks.

## 5. Idempotency semantics

1. Scope key by payer + operation. Save a fingerprint of relevant immutable request fields.
2. Same key/same fingerprint → return original payment or finalization result without executing a new debit.
3. Same key/different fingerprint → `409 IDEMPOTENCY_KEY_CONFLICT`.
4. Unique DB constraint, not in-memory Map or gateway cache, is the last line of defense against concurrent duplicates.
5. Duplicate OTP verification with **same finalization key** may replay recorded result; a new operation cannot reuse OTP to execute another settlement.
6. Exactly one debit ledger operation per successful payment via DB unique constraint.
7. A timeout after commit must be resolved by reading status. Do not blindly create a second transaction.

## 6. Consistency assertions for integration tests

After each concurrent test, query the **committed** DB and assert:

```text
wallet.balance_vnd >= 0
COUNT(successful payments WHERE invoice_id = X) <= 1
COUNT(debit ledger entries WHERE payment_id = P) <= 1
payment.status = SUCCEEDED => invoice.status = PAID
payment.status = SUCCEEDED => exactly one matching debit ledger entry
invoice.status = PAID => paid_by_payment_id references successful payment
sum(ledger debit amounts) matches total committed wallet change for test fixture
no FAILED payment has a committed debit / PAID claim
```

These are examples; if initial seed balance or non-payment ledger operations exist, account for them when computing totals.

## 7. Crash matrix

| Crash point | Expected authoritative state | Recovery |
|---|---|---|
| Before `BEGIN` | No settlement changes | User can retry same operation. |
| After invoice update, before wallet update, before COMMIT | Changes rolled back on connection termination | Retry same idempotency operation. |
| After wallet update, before ledger insert, before COMMIT | All uncommitted changes rolled back | Retry safely. |
| After COMMIT, before API response | Entire financial result is `SUCCEEDED` | Client polls `GET /payments/{id}`; same key returns prior result. |
| After COMMIT, before event publish | Financial result remains successful; outbox event pending | Relay retries eventual publication. |
| After publish before outbox marked sent | Broker may redeliver duplicate | Consumer dedup/unique intent; do not assert exactly-once SMTP. |

## 8. Why not a distributed Saga in baseline?

No need if canonical invoice and wallet balance are *both within one service-owned ACID database*. If student invoice status must instead be authoritative in `student_db`, this is no longer true and requires a full distributed consistency redesign. Never “update Tuition Service afterward” and call the whole workflow atomic.
