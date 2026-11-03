# 10 — Automated Testing, Concurrency Proof, and Demo Plan

## 1. Test pyramid and tooling

**Proposed tooling:** Vitest (domain/application), PostgreSQL Testcontainers for SQL/concurrency, NestJS HTTP integration tests, browser E2E (Playwright), Mailpit for deterministic email verification, Docker Compose for full-system demo. Tools may be replaced if equivalent tests are maintained.

| Layer | Primary target | Must verify |
|---|---|---|
| Domain unit | Money, Invoice status, Payment transitions, OTP expiry policy | Pure invariant behavior, edge cases |
| Application unit | Command/Query handlers, injected ports | Correct authorization, sequencing, failures/rollback intent |
| DB integration | SQL constraints + UnitOfWork | Actual atomicity, isolation, uniqueness and idempotency |
| API contract | Gateway + service HTTP | Zod schemas, status codes, auth, error envelope |
| Cross-service E2E | Frontend/real API + DB + Mailpit | Full happy path and visible final state |
| Failure injection | Kill worker, DB errors, duplicate messages, SMTP outage | No silent financial corruption or second debit |

## 2. Deterministic DB concurrency cases — rubric critical

### TC-CON-01: Two payments contend for same wallet

**Setup:** Wallet balance 1,000,000 VND; two **different unpaid** invoices of 800,000 VND; both OTP challenges valid; use two independent DB connections and a synchronization barrier so settlement requests actually overlap.

**Action:** Dispatch two finalizations concurrently.

**Assertions:** Exactly one `SUCCEEDED`, one business-rejected/failed; wallet balance = 200,000; exactly one debit entry of 800,000; one invoice PAID; the losing invoice remains UNPAID; no negative balance.

### TC-CON-02: Two wallets contend for same invoice

**Setup:** Two funded wallets, one unpaid invoice of 800,000 VND; independently created payment attempts + OTPs; synchronized finalization.

**Action:** Two users verify concurrently.

**Assertions:** Exactly one successful payment for the invoice; exactly one debit ledger record; winning wallet down 800,000; losing wallet unchanged; invoice PAID with correct payment reference; no double success.

### TC-CON-03: 100 competing requests

Parametrize the above with 20–100 independently initialized requests. Numbers are proposed demonstration loads, not lecturer requirements. Use start barrier and distinct DB connections; sequential `Promise.all` calls alone are not always evidence of contention.

## 3. Idempotency/replay cases

- Same key/same body submitted twice in parallel → one Payment; stable response.
- Same key/different body → conflict, no second payment.
- Verify OTP twice with new independent keys → cannot authorize second financial effect.
- Same verification key retried after response loss → returns recorded authoritative result without re-debit.
- Duplicate `PaymentSucceeded.v1` event → consumer dedup prevents duplicate notification intent.

## 4. OTP tests

- Code generated using secure source; 5-minute max TTL (exact boundary included).
- Two active OTPs never share a code even when generator collision is forced by test double.
- OTP tied to wrong payment and/or payer is rejected.
- OTP consumed only upon defined successful use; policy for failure approved in D-04.
- Expired, revoked, locked, and over-attempt OTPs cannot settle.
- No plaintext OTP in DB, outbox, exception dumps or application logs.

## 5. Failure matrix

| Injection | Expected proof |
|---|---|
| Kill payment process mid-DB transaction | No partial debit/PAID/history; connection rollback. |
| Fail ledger insert after wallet update | Entire transaction rollback including wallet and invoice. |
| Crash after commit before response | `GET payment` reports success; retry does not double debit. |
| Stop notification service | Successful payment remains successful; receipt pending/retried. |
| Stop broker/relay | Durable outbox event survives and resumes after restart. |
| Force duplicate broker delivery | Notification handler idempotent within its delivery record. |
| OTP email send fails | Correct failure/delivery status; payment not accidentally successful. |

## 6. DB-level assertions (stronger than response-only tests)

Before concluding a test, inspect committed tables and verify:

- `wallet.balance_vnd` equals opening balance less **successful** debit total.
- `payments` and `tuition_invoices` agree on the winning payment.
- At most one successful payment per invoice, enforced by DB as well as code.
- No ledger debit exists for failed payment.
- OTP is not re-usable after successful settlement.
- Outbox and payment state are co-committed when receipt path is enabled.

## 7. Demo script aligned to rubric

1. `docker compose up ...`; show running services and health statuses.
2. Log in; show profile/balance/history from real databases.
3. Look up MSSV; show student name, full tuition amount and unpaid status.
4. Begin payment; inspect OTP in Mailpit, verify it; show PAID, decreased balance, ledger/history, receipt.
5. Trigger same-wallet concurrency with fixed fixture, show exactly one success and final balance.
6. Trigger same-invoice/different-wallet concurrency, show exactly one success and losing wallet untouched.
7. Demonstrate duplicate request/OTP replay; show no second debit.
8. Optional: turn off notification service, complete a payment, restart and show receipt retry.
9. Show Use Case, ERD, Microservices Architecture, sequence diagram, OpenAPI and tests.

## 8. Demo acceptance gate

A test case counts only if it uses the **real service path and real DB constraint/transaction behavior**. Mock-only unit tests do not prove rubric concurrency. Test fixtures must be resettable; tests should not depend on previous manual UI clicks or a specific wall-clock minute.
