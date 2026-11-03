# 06 — REST API Contract Plan (Draft, not final OpenAPI)

**Rule:** This document is a proposed contract. The source requires *APIs with proper URI, HTTP methods, models, codes, validation/error handling*, but does **not** prescribe these exact routes. Authoritative API implementation must be accompanied by `openapi.yaml` before feature completion.

## 1. Client-facing endpoint catalog (via Gateway)

| Method | Path | Auth | Use case | Typical success |
|---|---|---|---|---|
| `POST` | `/api/v1/auth/login` | Public | Username/password login | `200` token + user summary |
| `GET` | `/api/v1/me` | Required | Payer profile; may compose identity and finance | `200` |
| `GET` | `/api/v1/wallet` | Required | Available balance (payer derived from JWT) | `200` |
| `GET` | `/api/v1/students/{studentId}/tuition` | Required | Student name + authoritative invoice amount/status | `200` |
| `POST` | `/api/v1/payments` | Required | Create payment tied to canonical invoice, initiate OTP | `201` or `202` (decide according to delivery semantics) |
| `POST` | `/api/v1/payments/{paymentId}/verify-otp` | Required | Verify OTP and execute atomic settlement | `200` final result or `202` only if true in-progress state exists |
| `GET` | `/api/v1/payments/{paymentId}` | Required | Authoritative state for timeout recovery | `200` |
| `GET` | `/api/v1/payments` | Required | Paginated payer payment history | `200` |
| `POST` | `/api/v1/payments/{paymentId}/resend-otp` | Required | Recommended optional OTP rotation | `200`/`202` |

No public `PATCH /wallet/balance`, `PATCH /invoice/paid`, `POST /debit` or self-registration endpoint should exist unless explicitly requested. Seed balances and invoices via private scripts/migrations.

## 2. Proposed request / response examples

### Login

```json
POST /api/v1/auth/login
{"username":"demo.payer","password":"<provided-in-demo>"}
```

```json
200 OK
{"accessToken":"<redacted>","tokenType":"Bearer","expiresInSeconds":3600}
```

No tokens or passwords are printed to server logs. Actual token lifetime is configured and documented, not hardcoded.

### Student + tuition lookup

```json
200 OK
{
  "student": {"studentId":"<MSSV>", "fullName":"Example Student"},
  "invoice": {"invoiceId":"<invoice-uuid>", "amountVnd":"1500000", "status":"UNPAID"}
}
```

This is a Gateway composition: Academic Directory knows student identity; Financial Core knows authoritative invoice amount/paid status. `amountVnd` is a **decimal string** to preserve 64-bit exactness when necessary; APIs must document serialization clearly.

### Initiate payment (send OTP)

```http
POST /api/v1/payments
Authorization: Bearer <JWT>
Idempotency-Key: <opaque-client-key>
Content-Type: application/json

{"invoiceId":"<invoice-uuid>","acceptedTermsVersion":"v1"}
```

```json
201 Created
{
  "paymentId":"<payment-uuid>",
  "status":"PENDING_OTP",
  "amountVnd":"1500000",
  "otpExpiresAt":"<ISO-8601 timestamp>",
  "deliveryStatus":"REQUESTED"
}
```

**Do not accept:** `payerId`, `walletId`, arbitrary amount, `status` or `studentName` as authoritative mutable request values. The payer comes from auth, the amount and invoice from owned records.

### Verify OTP

```http
POST /api/v1/payments/<paymentId>/verify-otp
Authorization: Bearer <JWT>
Idempotency-Key: <verification-operation-key>
Content-Type: application/json

{"otp":"123456"}
```

```json
200 OK
{
  "paymentId":"<payment-uuid>",
  "status":"SUCCEEDED",
  "invoiceId":"<invoice-uuid>",
  "amountVnd":"1500000",
  "completedAt":"<ISO-8601 timestamp>"
}
```

OTP above is a **documentation placeholder**, never a system default or production code.

## 3. Error taxonomy

| HTTP | Stable code | Example condition |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Malformed UUID, invalid body/OTP format. |
| `401` | `UNAUTHENTICATED` / `INVALID_CREDENTIALS` | Missing/invalid JWT or login credentials. |
| `403` | `FORBIDDEN` | Authenticated payer accessing another payer's payment history. |
| `404` | `STUDENT_NOT_FOUND`, `INVOICE_NOT_FOUND`, `PAYMENT_NOT_FOUND` | Resource absent (avoid leaking information per authorization policy). |
| `409` | `INVOICE_ALREADY_PAID`, `PAYMENT_ALREADY_FINALIZED`, `IDEMPOTENCY_KEY_CONFLICT` | Current state conflicts. |
| `422` | `INSUFFICIENT_FUNDS`, `OTP_INVALID`, `OTP_EXPIRED`, `OTP_ALREADY_CONSUMED` | Valid request syntax but business rule failed. |
| `429` | `OTP_ATTEMPTS_EXCEEDED`, `RATE_LIMITED` | Abuse prevention policy. |
| `503` | `DEPENDENCY_UNAVAILABLE` | Temporary internal service/mail dependency unavailable. |
| `500` | `INTERNAL_ERROR` | Unexpected internal failure; never expose implementation/secrets. |

Not every OTP error should be distinguishable externally (information leakage); public mapping can combine some errors while preserving detailed *safe* internal metrics.

**Standard envelope:**

```json
{
  "error": {
    "code": "INVOICE_ALREADY_PAID",
    "message": "Tuition debt has already been paid",
    "correlationId": "<correlation-id>"
  }
}
```

## 4. Security / contracts

- Verify JWT and bind payer identity at boundary, but **Payment Service must also enforce authorization**; never trust Gateway alone.
- Explicit Zod schemas per endpoint and version; DTO schema external to domain.
- Every payment record read/list operation filters by authenticated payer; don't expose another user's balance/history.
- Pagination on history, deterministic sort, safe limits.
- Respect HTTP semantics: `GET` no state change; `POST` for payment initiation/OTP verification; deterministic repeated `POST` via idempotency.
- Required `Idempotency-Key` on payment initiation; strongly recommend separate verification idempotency key. Unique scoped `(payerId, key, operation)` plus fingerprint to reject same key/different payload. The fingerprint for OTP verification must NOT retain raw OTP; use protected HMAC or compare only safe operation identity as designed.
- The UI MUST use `GET /payments/{id}` after ambiguous client timeout instead of assuming success/failure.

## 5. Internal endpoints and message contracts (proposed)

- `GET /internal/students/{studentId}` — Academic Directory read.
- `GET /internal/invoices/{invoiceId}` — Payment-owned invoice read if required by Gateway.
- `POST /internal/notifications/otp` — transient confidential OTP delivery request, authenticated service-to-service.
- Event `PaymentSucceeded.v1` — `eventId`, `paymentId`, payer email reference/snapshot policy, `invoiceId`, `amountVnd`, timestamp, correlationId. Avoid raw OTP, password or access token.

No external caller should be allowed to invoke internal provider endpoints directly. Use network boundary + service credentials/approved trust controls.

## 6. Definition of complete API design

- [ ] OpenAPI schema validates.
- [ ] Every main use case has a route, request model, success and error model.
- [ ] Versioned paths and documented auth header.
- [ ] Validation and authorization tested at controller/HTTP layer.
- [ ] No endpoint permits manipulation of source-of-truth amount, paid status or balance without the settlement use case.
