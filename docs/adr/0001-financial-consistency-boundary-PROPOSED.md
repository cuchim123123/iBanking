# ADR-0001 — One Authoritative Financial Settlement Boundary

**Status: PROPOSED — needs user approval before financial schema implementation**  
**Related decisions:** D-01, D-02, D-03, D-14  
**Requirement drivers:** A-12 to A-15, R1/R2 transaction and concurrency criteria.

## Context

The assignment requires that debit of a payer's account, tuition `PAID` status and payment history remain consistent, including two concurrency races. If wallet and invoice are independently authoritative in two databases, an ordinary local SQL transaction cannot atomically commit both.

## Decision (proposed)

Use a dedicated `payment-service` (Financial Core) to own canonical, immutable issued tuition invoices and paid status, wallets, payments, OTP, ledger and financial outbox in **one PostgreSQL database**. An independently deployed academic-directory service owns student metadata only. Identity is separate; notifications are separate.

## Alternatives rejected for initial implementation

- Split Wallet Service and Tuition Service, each with authoritative writes: requires Saga/compensations, recovery and new failure modes.
- Single application monolith: easier transaction but risks rubric score cap.
- Distributed 2PC: operational and conceptual burden not justified.

## Consequences

**Positive:** One ACID transaction for invoice+wallet+ledger+history; simple, demonstrable concurrency correctness; smaller crash/recovery surface.

**Negative:** Payment/Financial Core owns several related aggregates and is larger than narrowly split services. Academic Directory does not own invoice status. University invoice provisioning/changes need a versioning strategy; the simulation should use immutable invoices or an explicitly approved synchronizing interface.

## Approval checklist

- [ ] Confirm invoice identity/multiplicity and amount immutability.
- [ ] Confirm owner of `PAID` status and canonical invoice amount.
- [ ] Confirm service boundary accepted by team/instructor (or choose alternate).
- [ ] Update architecture, ERD and APIs, then mark ADR ACCEPTED.
