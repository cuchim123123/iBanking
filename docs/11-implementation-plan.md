# Ordered implementation plan

Pause after every phase for owner review. Implement one vertical slice at a time and record verification in PROGRESS.md.

| Phase | Deliverable and exit evidence |
|---|---|
| 0 | Approved business ownership and settlement semantics in ADR-0005. |
| 1 | Review revised ERD, use case, architecture, state, sequence and both API contracts. |
| 2 | pnpm workspace, strict TypeScript, independent Banking and University NestJS deployments and databases, web shell, Compose, Mailpit, typed configuration and health checks. Prove service communication. |
| 3 | Banking login/profile/balance and authoritative University MSSV lookup through Banking. Demonstrate integrated UI and seeded data. |
| 4 | Banking payment initiation and OTP with persisted authorization and work. Prove identity, amount, expiry, uniqueness and replay rules. |
| 5 | Guarded debit, University confirmation, inquiry, status and linked reversal. Prove durable transitions, terminal outcome fencing and correct authoritative reads. |
| 6 | Real PostgreSQL races and failure-injection tests from the test plan. |
| 7 | Exercise receipt delivery, reconciliation, retry exhaustion and operational alerts. |
| 8 | Complete web flow, deployment docs, rubric evidence and repeatable demo. |

Before schema or API changes update the accepted ADR, diagrams, contracts and associated tests. Use Zod-validated injected configuration. Retain the phase review gate before starting the next phase.
