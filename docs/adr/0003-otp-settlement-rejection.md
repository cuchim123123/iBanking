# ADR-0003 — OTP authorization and failure outcome

**Revised 2026-11-04 under ADR-0005.**

Banking consumes a valid, bound OTP in the transaction that records PROCESSING, the verification response and revalidation work. The hold follows in a separate guarded transaction. Definitive pre-hold rejection fails the attempt. After dispatch, only matching University rejection or closure releases funds. A fresh attempt requires a fresh OTP. Same-key retries replay the original authorization response and use the payment status URL for current state.
