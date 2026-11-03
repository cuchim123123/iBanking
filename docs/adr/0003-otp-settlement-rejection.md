# ADR-0003 — OTP authorization and failure outcome

**Revised 2026-11-04 under ADR-0005.**

Banking consumes a valid, bound OTP in the same local transaction that records PROCESSING, the verification response and revalidation work. Definitive pre-debit rejection ends in FAILED. Definitive University rejection after debit creates durable reversal work. An unknown outcome remains pending. A fresh attempt requires a fresh OTP. Same-key retries replay the stored authorization result and use the payment status URL for current state.
