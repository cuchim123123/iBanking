# ADR-0001 — Authoritative financial settlement boundary

**Historical.** D-03 and D-14 were superseded by [ADR-0005](0005-external-banking-tuition-settlement.md) on 2026-11-04. D-01 and D-02 carry forward under University ownership.

Payment Service owns the canonical invoice and PAID state, wallets, payments, OTP challenges, ledger, idempotency records and receipt outbox in one PostgreSQL database. Seed one full tuition obligation per MSSV. The issued amount is immutable and adjustments are outside the demo. Academic Directory owns MSSV and student identity. Identity owns payer credentials and contact details. Notification owns receipt delivery state.

Finalization uses the canonical local invoice and a single ACID transaction. Saga, TCC, 2PC and cross-service financial transactions are excluded. Other services access owned data through authenticated contracts. Future invoice replacement, semester billing or campus integration needs a new decision covering obligation identity and stale attempts.

A single financial owner allows PostgreSQL to enforce both required races and keeps committed financial reads consistent. See the ERD, settlement sequence, ADR-0003 and ADR-0004.
