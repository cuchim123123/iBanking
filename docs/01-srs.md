# 01 — Software Requirements Specification (SRS)

**Status:** Phase 0 business decisions approved. Proposed engineering targets remain subject to review. See `00-source-analysis.md` for evidence IDs.

## 1. Product objective and roles

Develop a simulated iBanking tuition-payment subsystem in which a pre-registered authenticated payer can pay **the entire outstanding debt** of a TDTU student identified by MSSV. Demonstrate real microservice communication, persistent state, financial consistency, OTP/email, UI, APIs and the two concurrency races.

**Actors:** (1) iBanking account holder / payer; (2) external email service (supporting system). The student whose tuition is paid can be a distinct beneficiary but is not necessarily an interactive user. Admin, university billing clerk and external banking gateway are not mandated.

## 2. Functional requirements

| ID     | Source        | Statement                                                                                                                                        | Verification / acceptance                                                                                                                     |
| ------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 | A-02          | Authenticate using username and password; no self-registration is necessary.                                                                     | Successful/failed login cases; seeded users.                                                                                                  |
| FR-002 | A-03          | Show authenticated account holder's name, phone, email, available balance and payment history.                                                   | UI data matches service-backed persisted records.                                                                                             |
| FR-003 | A-04          | Populate payer name/phone/email from login account, read-only.                                                                                   | API ignores forged payer identity or rejects it.                                                                                              |
| FR-004 | A-05          | Look up by MSSV and show student name and debt.                                                                                                  | Valid MSSV returns student and canonical payable amount; unknown MSSV is rejected.                                                            |
| FR-005 | A-01/A-06     | Permit paying a different student's tuition; disallow partial payments.                                                                          | Same-user and third-party payments work; amount not overrideable by client.                                                                   |
| FR-006 | A-07          | Display payer balance, full amount and system terms before confirmation.                                                                         | Integration/UI test.                                                                                                                          |
| FR-007 | A-08          | Gate payment confirmation on valid details, existing unpaid debt and sufficient available funds.                                                 | Client and server both validate; stale checks are reverified at settlement.                                                                   |
| FR-008 | A-09          | On confirmation, associate an OTP challenge with payment and email the OTP.                                                                      | Integration test with controlled email stub.                                                                                                  |
| FR-009 | A-10          | OTP belongs to exactly one payment, differs from other currently valid OTPs, expires at or before five minutes, and is successfully usable once. | Uniqueness, expiry, wrong payment, replay and parallel verification tests.                                                                    |
| FR-010 | A-11          | Final user confirmation supplies OTP; only valid unexpired OTP permits settlement.                                                               | Invalid, expired, reused and mismatched OTP do not settle.                                                                                    |
| FR-011 | A-12          | After OTP confirmation, recheck payment eligibility and balance.                                                                                 | Race tests change state between OTP issuance and settlement.                                                                                  |
| FR-012 | A-12/A-15     | On success: debit full amount; mark tuition paid; save payment and ledger/history; return final status.                                          | After SUCCEEDED, capture, paid tuition and posted history agree. Processing may reduce available balance. Failed payment has no posted debit. |
| FR-013 | A-12          | Send confirmation email for a successful payment.                                                                                                | Email send attempt observable; retry policy documented.                                                                                       |
| FR-014 | A-13          | Concurrent payments by same wallet cannot overspend.                                                                                             | Real PostgreSQL parallel test, balance invariant maintained.                                                                                  |
| FR-015 | A-14          | Concurrent payments for the same debt cannot both hold funds within Banking or both succeed.                                                     | Real PostgreSQL parallel test; exactly one successful settlement.                                                                             |
| FR-016 | DEL-03        | Provide REST endpoints, request and response models, status codes, validation and consistent error handling.                                     | OpenAPI matches actual implementation/contract tests.                                                                                         |
| FR-017 | DEL-07        | Provide integrated Web UI: login → account → lookup → initiate → OTP → result/history.                                                           | E2E browser-to-backend scenario.                                                                                                              |
| FR-018 | DEL-04/DEL-08 | Persistent database, sample data and reproducible run/demo instructions.                                                                         | Fresh Docker Compose deployment and smoke tests.                                                                                              |

## 3. Correctness invariants (system-wide)

- `INV-001`: Posted and available payer balances stay nonnegative. Active holds remain covered until capture or release.
- `INV-002`: Each **canonical tuition debt / invoice** has at most one successful settlement.
- `INV-003`: A successful settlement has exactly one financial debit in the ledger and a matching paid invoice/status/history record.
- `INV-004`: A failed payment produces no posted debit and no University acceptance for that operation. Any held funds are released on authoritative terminal evidence or proved non-dispatch.
- `INV-005`: A repeated submission of the same logical operation does not create a second debit (hardening proposed for top-score rubric).
- `INV-006`: A consumed OTP cannot authorize a second settlement; every accepted OTP belongs to the correct payment, is unexpired and not simultaneously assigned as an active OTP to another payment.
- `INV-007`: The payment amount equals the authoritative outstanding invoice amount, not client-supplied values.
- `INV-008`: Payment success is independent from email delivery success; email failure does not reverse committed money (approved D-09).

## 4. Non-functional requirements

| ID      | Classification  | Source          | Measurable acceptance / verification                                                                                          |
| ------- | --------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| NFR-001 | Consistency     | [A]/[R]         | Zero invalid final states across real DB concurrency and crash-point tests.                                                   |
| NFR-002 | Security        | [D]/[P]         | Protected endpoints require authentication; password stored as strong salted hash; OTP/token/password never included in logs. |
| NFR-003 | Integrity       | [D]/[P]         | Unique constraints, CHECK constraints, FKs (within DB), idempotency guarantee enforce correctness even with API retries.      |
| NFR-004 | Recoverability  | [P]/R3 top band | Process termination preserves recoverable local work and the user can query authoritative workflow status.                    |
| NFR-005 | Auditability    | [A]/[P]         | Persistent history and immutable debit ledger; structured correlated logs; no PII/OTP exposure.                               |
| NFR-006 | API design      | [R]             | Versioned REST, OpenAPI, validation, stable error envelopes and status codes.                                                 |
| NFR-007 | Maintainability | [U]/R3 top band | DDD, CQRS, Clean Architecture, SOLID and service ownership rules in `05-engineering-standards.md`.                            |
| NFR-008 | Testability     | R3 top band     | Unit, integration, E2E and BOTH concurrency scenarios runnable with deterministic fixtures.                                   |
| NFR-009 | Deployability   | [R]             | Documented environment setup, separate runnable services, working Docker Compose and health endpoints.                        |
| NFR-010 | Observability   | R3 top band     | Correlation ID at entry, structured request/error/audit logs and transaction state traceability.                              |
| NFR-011 | OTP safety      | [A]/[P]         | Five-minute maximum TTL, one successful use and active-code uniqueness; failed-attempt and resend limits are configurable.    |
| NFR-012 | Performance     | [P]             | Set an actual measured target only after local baseline and hardware constraints are known. No invented lecturer SLA.         |
| NFR-013 | Resilience      | [P]             | Notification provider outage does not corrupt financial outcome; retryable errors are differentiated from permanent errors.   |

**Priority:** Correctness > recoverability > API/UI completeness > observability/performance optimization.

## 5. In / out of scope

**In:** Mock iBanking login, profile, wallet balance, seeded student/debt, own/other tuition payment, OTP email, final settlement, history, receipt email, concurrency, microservices, tests and deployment.

**Out unless approved:** Self-registration, password reset, external banks, real money, tuition installments, loan products, refunds as user features, KYC, internal operator dashboard, campus billing system integration, event sourcing, read replica/CQRS projections, CDC, Kubernetes, Redis-based distributed locking.

## 6. Acceptance examples (Gherkin-style)

```gherkin
Scenario: Pay someone else's tuition
  Given payer A is authenticated and has available balance 2000000 VND
  And student B has an unpaid tuition invoice of 1500000 VND
  When payer A confirms the invoice and verifies the valid transaction OTP
  Then payer A has 500000 VND remaining
  And B's invoice is PAID exactly once
  And payer A's payment history contains one successful debit

Scenario: Insufficient balance at final verification
  Given a payer starts an OTP flow while their balance is sufficient
  And a separate committed payment reduces their available balance
  When the payer verifies the OTP
  Then the tuition payment cannot succeed or overdraw the wallet

Scenario: Contended invoice
  Given two accounts are both funded and target the same unpaid invoice
  When their valid OTP payment confirmations race concurrently
  Then exactly one becomes successful
  And the other account is not debited
```

Sample amounts are **test fixtures**, not business constraints.

## Enterprise Scale-Out Addendum ([ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md))

While preserving all assignment functional requirements (`FR-001`–`FR-018`) and financial invariants (`INV-001`–`INV-008`), the enterprise scale-out target separates **Student Management (`student-db`)** from **Tuition Management (`tuition-db`)** and consolidates cross-context payment history across **Banking, Tuition, and Student** streams via Debezium CDC + Kafka into a **MongoDB Replica Set (`rs0`)** CQRS read model, guarded by `payer_watermarks` coverage verification and automatic `banking-db` primary fallback.
