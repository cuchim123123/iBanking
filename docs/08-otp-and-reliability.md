# 08 — OTP, Email Delivery, Outbox and Reliability

## 1. Explicit OTP rules vs proposals

**Assignment `[A]`:** Email to the payer after transaction confirmation; OTP tied to exactly one transaction, different from all other currently valid OTPs, max validity **five minutes**, one successful use. Final settlement only with correct unexpired OTP.

**Proposals `[P]`:** 6-digit numeric code, keyed fingerprint/HMAC at rest, max failed attempts, resend cooldown, transport security, mail-test adapter, post-commit confirmation receipt with durable outbox.

## 2. Secure OTP generation and binding

- Generate via injected cryptographically secure RNG (`OtpGeneratorPort`); never `Math.random()`.
- Use injectable `ClockPort` so expiry boundaries are testable, but compare against trusted DB/server time at finalization.
- Bind to `paymentId` and payer; verify payer authorization at the API boundary AND in use case.
- Do not persist/log plaintext OTP or include it in ordinary integration events.
- Store a keyed HMAC verifier/fingerprint. **Global active-code uniqueness** must be enforceable: a fingerprint derived from `(secret, code)` is comparable across active challenges; a verifier computed from `(paymentId, code)` alone would **not** enforce that source requirement.
- Add a partial unique index on `code_fingerprint` **where status is ACTIVE**, or an equivalent atomic allocation mechanism. A transaction assigning a colliding active code must retry generation (bounded attempts).
- Expired challenges can remain conservatively reserved until marked EXPIRED; expiry cleanup/transition must be transactionally coordinated with issuance. Never allow two **currently valid** challenges to hold the same code.
- On resend, rotate/expire previous challenge **before** allocating a replacement; no two simultaneously valid codes for one payment.
- Use constant-time verifier comparison where applicable, explicit attempt limits and no secret-revealing error responses.

**Caveat:** If the OTP space is 6 decimal digits, global uniqueness imposes capacity limits on simultaneous active OTPs. For this course-scale simulation, acceptable; choose a longer code/alphabet if active volume or collision pressure makes this unreliable.

## 3. OTP state model

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: create
  ACTIVE --> EXPIRED: now >= expiresAt
  ACTIVE --> REVOKED: resend/cancel
  ACTIVE --> LOCKED: too many failed attempts
  ACTIVE --> CONSUMED: successful finalization
  EXPIRED --> [*]
  REVOKED --> [*]
  LOCKED --> [*]
  CONSUMED --> [*]
```

`ACTIVE` is logical current validity, not a license for expired-but-not-cleaned records to work. Verification must always inspect `expiresAt` even if status cleanup hasn't happened.

**Decision gate `D-04`:** What happens to a *correct OTP* if final settlement fails due to balance/invoice state? Proposed default: terminal `FAILED` + challenge `REVOKED`, requiring new transaction; implement rollback and failure-recording carefully. The assignment explicitly says only “one successful use”, not this consumption policy.

## 4. OTP email vs receipt email (different requirements)

### OTP delivery: simple baseline

1. Payment Service durably records new challenge (with protected verifier).
2. After commit, Payment obtains the payer email from an authenticated/trusted Identity source (not user input), then calls Notification Service internal API **with transient OTP plaintext over the protected internal channel**.
3. Notification Service sends through configured SMTP (`Mailpit` locally).
4. If provider fails, preserve payment `PENDING_OTP`, return honest delivery status, allow rate-limited resend/retry. Do not mark payment successful or expose OTP via API to compensate.

**Limitation:** A process crash after saving challenge but before transmitting OTP can leave it undelivered. A resend/expiry pathway resolves user progress; if guaranteed delivery of a particular code is desired, choose **encrypted** durable OTP payload delivery and document key management. Do not write raw OTP to an outbox table by accident.

### Successful-payment receipt: recommended reliable async delivery

```mermaid
flowchart LR
  TX["Payment DB COMMIT"] --> OUT[("OutboxEvent")]
  OUT --> RELAY["Outbox Relay"]
  RELAY --> BROKER["RabbitMQ"]
  BROKER --> NOTI["Notification Consumer"]
  NOTI --> MAIL["SMTP"]
```

- Payment and outbox intent inserted atomically (same SQL transaction).
- Relay publishes from durable pending events and records sent status only after broker acknowledgment.
- Relay can retry after crash; duplicate delivery **is possible**.
- Notification consumer uses inbox/unique event ID or notification intent ID to deduplicate its own processing.
- SMTP send and DB update do not form one cross-system ACID transaction; after crash after SMTP accepted but before marking sent, duplicate email may still occur. Document **at-least-once processing**, do not promise impossible exactly-once external email.

## 5. CDC is optional, not equivalent to Outbox

- **Transactional Outbox** = commit business state and publish intent together.
- **Polling relay** = one simple transport implementation.
- **CDC (e.g. Debezium)** = alternative mechanism to observe committed outbox changes from PostgreSQL WAL/logical decoding; it still needs compatible broker integration.
- Neither CDC nor Kafka is mandated by assignment. Prefer reliable minimal relay before introducing Debezium operational complexity.

## 6. Security and operational tests

- OTP different across concurrently active payments; collisions automatically retried.
- Same code bound to different payment rejected, even if code appears syntactically valid.
- One correct finalization followed by replay cannot debit twice.
- Expiry at exact boundary is rejected (`now >= expiresAt`).
- Max-failure / resend cooldown configuration is validated and tested.
- After payment commit, take down email and confirm balance/invoice/history remain correct.
- Restart outbox relay; ensure no event lost and duplicate deliveries are handled.
- Inspect logs, DB tables and integration messages for plaintext OTP/password leakage.
