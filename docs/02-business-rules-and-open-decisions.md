# 02 — Business Rules, Edge Cases, Decision Register

## Rules derived from the assignment

| Rule   | Required behavior                                                                  | Edge-case consequence                                                                |
| ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| BR-001 | Payment can target the payer's student ID or another person's student ID.          | Payer identity and beneficiary identity must be separate.                            |
| BR-002 | Only the entire outstanding tuition may be paid.                                   | Reject partial amount and forged client amount.                                      |
| BR-003 | An invoice must exist and be unpaid when finalizing.                               | Stale UI display must not bypass server-side checks.                                 |
| BR-004 | Available balance >= tuition amount at settlement time.                            | Concurrent debits may invalidate an earlier successful check.                        |
| BR-005 | OTP belongs to a payment and expires within 5 minutes.                             | Verify payment binding and expiration using server/DB time.                          |
| BR-006 | OTP cannot equal an OTP of another concurrently valid transaction.                 | Unique active-code allocation requires database enforcement.                         |
| BR-007 | OTP may be used successfully only once.                                            | Replayed OTP cannot create another debit.                                            |
| BR-008 | Debit, PAID status and persisted financial history agree.                          | Banking captures on durable acceptance and releases on durable rejection or closure. |
| BR-009 | Exactly one successful settlement per debt, even across different paying accounts. | Database-enforced conditional state transition / unique successful settlement.       |

## Decision register

Record an answer and rationale in `docs/adr/`. Agents may recommend defaults, but **must not silently lock these in if they affect ownership or business semantics**.

| ID   | Question                                                | Policy or proposal                                                                                                                                                                                                                         | Status / blocking?             |
| ---- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| D-01 | How many tuition debts can one MSSV have?               | One seeded full obligation per MSSV (ADR-0006).                                                                                                                                                                                            | Approved 2026-11-03            |
| D-02 | Can tuition amounts change after publication?           | Banking pins exact amount and version at authorization. The approved Pass 6 University admin flow allows a versioned revision of an OPEN obligation. PAID records remain immutable.                                                        | Approved 2026-11-03            |
| D-03 | Who owns student master data vs tuition PAID state?     | Student Management owns canonical `Student` profiles in `student-db`; Tuition owns canonical obligations & `PAID` in `tuition-db` (with replicated `student_snapshots`); Banking owns money & workflow (ADR-0006 / ADR-0008).              | Enterprise Target (ADR-0008)   |
| D-04 | When is OTP consumed?                                   | Consume on durable Banking authorization. Resolve held funds through ADR-0006.                                                                                                                                                             | Approved                       |
| D-05 | OTP length and allowed alphabet?                        | 6 digits via CSPRNG; enforce code uniqueness among active codes in DB.                                                                                                                                                                     | No if policy accepted          |
| D-06 | Failed attempts, resend policy and resend TTL?          | Configurable attempt and issuance limits. A still-eligible payment requires a fresh OTP after Redis loses an unverified challenge. PostgreSQL preserves committed verification. See [ADR-0012](adr/0012-otp-generation-and-cache-loss.md). | OTP cache-loss policy approved |
| D-07 | Currency/precision?                                     | VND integers (`BIGINT`) within database; API money serialized as decimal string, never floating point.                                                                                                                                     | No if VND-only approved        |
| D-08 | What constitutes a user account number?                 | Account ID (UUID) internally; separate display number if required. Do not invent bank numbering format.                                                                                                                                    | No                             |
| D-09 | Is successful payment allowed when receipt email fails? | Preserve SUCCEEDED and retry receipt delivery independently (ADR-0004).                                                                                                                                                                    | Approved 2026-11-03            |
| D-10 | Receipt transport                                       | Banking PostgreSQL outbox and email adapter (ADR-0004).                                                                                                                                                                                    | Approved baseline              |
| D-11 | Which email testing mode?                               | Mailpit SMTP in Docker for deterministic local demonstration; optionally external SMTP via validated config.                                                                                                                               | No                             |
| D-12 | Who can access historical payments?                     | Authenticated account owner only; no admin endpoints unless approved.                                                                                                                                                                      | No                             |
| D-13 | Terms and conditions acceptance?                        | Show static/versioned terms and require user confirmation; storage of acceptance per payment is a design option.                                                                                                                           | No                             |
| D-14 | University dependency at settlement?                    | University durably queues, decides and can close a payment under a bounded acceptance window. Capture or release requires matching outcome evidence after dispatch (ADR-0006). Settlement has zero dependency on Student Management.       | Approved                       |
| D-15 | Enterprise CQRS read model store?                       | **MongoDB Replica Set (`rs0`)** consolidating Banking, Tuition, and Student streams into `payment_history_cases`, guarded by per-payer `payer_watermarks` coverage and automatic fallback to Banking PostgreSQL (ADR-0008).                | Proposed (ADR-0008)            |

## Edge cases requiring test coverage

- Unknown MSSV, nonexistent invoice, already-paid invoice.
- Debt amount zero/negative or currency mismatch (strictly reject `<= 0 VND` tuition obligations and payments; wallet balances remain `>= 0 VND`).
- Payer trying to override account identity, invoice amount or payment status in HTTP payload.
- Invoice becomes PAID between lookup and OTP verification.
- Wallet balance decreases between payment initiation and OTP verification.
- Two valid payments for the same invoice compete; one loses with zero debit.
- Two payments from the same wallet compete for insufficient combined funds.
- Same idempotency key submitted twice concurrently; same key with different request body.
- Duplicate final-confirmation requests and OTP replay.
- OTP wrong, expired at boundary, exhausted attempts, resent, delivered late, wrong payment ID.
- Email provider timeout before/after request acceptance; receipt redelivery, service restart.
- DB transaction failure, deadlock or process crash before/after commit.
- UI network timeout after server commit (client must query status, not submit a new debit blindly).

## Decision discipline

- **Must ask:** A design that changes core financial data ownership, introduces cross-service settlement/Saga, alters OTP consumption semantics, or allows tuition amount mutation.
- **May choose and document:** Folder names, styling, logger/ORM library, mail test adapter, nonbusiness retry values, local Docker ports, provided they are configurable and consistent.
- **Never assume:** External real-money banking integration, an academic semester billing change without approval, or a guarantee of exactly-once email delivery. Note: Student Bounded Context separation and MongoDB consolidated CQRS read projection are governed explicitly by [ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md).
