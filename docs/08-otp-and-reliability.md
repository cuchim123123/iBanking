# OTP and reliability

Banking issues a payer- and transaction-bound OTP. Use secure randomness, a keyed fingerprint, bounded collision retries, database-enforced active-code uniqueness, one active challenge per attempt and a TTL of at most five minutes. Expired entries can conservatively occupy the active fingerprint until cleanup. Never store plaintext OTP or log it. After challenge commit, send it through the mail adapter. Record delivery outcome separately and allow a fresh initiation after expiry. Rate-limit issuance and failed verification.

Consume the challenge once when committing durable authorization. Same-key replay returns the original authorization response. Enqueue receipt delivery only with committed Banking SUCCEEDED. Deduplicate receipt intent and retry mail with bounded backoff. A lost SMTP acknowledgment can result in duplicate email. See [ADR-0003](adr/0003-otp-settlement-rejection.md) and [ADR-0004](adr/0004-receipt-delivery.md).
