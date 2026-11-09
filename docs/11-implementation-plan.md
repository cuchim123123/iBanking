# Ordered implementation plan

Pause after every phase for owner review. Implement one vertical slice at a time and record verification in PROGRESS.md.

| Phase | Deliverable and exit evidence |
|---|---|
| 0 | Approved business ownership and settlement semantics in ADR-0006. |
| 1 | Review revised ERD, use case, architecture, state, sequence and all three API contracts. |
| 2 | pnpm workspace, strict TypeScript, independent Banking and University NestJS deployments and databases, web shell, Compose, Mailpit, typed configuration and health checks. Prove service communication. |
| 3 | Banking login/profile/balance and authoritative University MSSV lookup through Banking. Demonstrate integrated UI and seeded data. |
| 4 | Banking payment initiation and OTP with persisted authorization and work. Prove identity, amount, expiry, uniqueness and replay rules. |
| 5 | Guarded holds, University submission, callback, inquiry and closure, then Banking capture and release. Prove durable terminal outcomes and correct authoritative reads. |
| 6 | Real PostgreSQL races and failure-injection tests from the test plan. |
| 7 | Exercise receipt delivery, reconciliation, retry exhaustion and operational alerts. |
| 7A | Adopt paired command use-case folders. Move Banking OTP authorization and tuition revalidation into the Payment aggregate. Verify existing transactions and replay. |
| 7B | Move Banking initiation and settlement decisions into domain behavior. Preserve the local transaction boundaries and shared terminal finalization path. |
| 7C | Move University eligibility and confirmation lifecycle rules into domain behavior. Preserve the cutoff, fencing, and terminal publication guarantees. |
| 8A | Multi-stage container packaging fix: update Dockerfile with workspace package manifests, Prisma schemas and prisma:generate, and tsconfig base configs for clean Compose builds. |
| 8B | Web UI real-time experience: add automatic 1.5s interval polling hook during transient payment states (PROCESSING, AWAITING_UNIVERSITY) and auto-refresh balance and debt. |
| 8C | Edge API Gateway / Reverse Proxy: evaluate and implement unified edge ingress (port 8080) for client traffic with centralized CORS and tracing, preserving direct East-West B2B isolation for University. |
| 8D | Real PostgreSQL concurrency and fault verification: run full integration (8 tests), settlement race tests (18 tests, including same-wallet overspending and same-invoice duplicate settlement), and operations (4 tests). |
| 8E | Operational recovery and runbook verification: audit ops CLI (status, redrive, reconcile) for both Banking and University against docs/13-operations-runbook.md. |
| 8F | Final defense package and deliverable assembly: export UML Use Case, ERD, and Architecture diagrams, assemble concurrency test transcripts, Mailpit OTP/receipt evidence, and update PROGRESS.md and README.md. |

Before schema or API changes update the accepted ADR, diagrams, contracts and associated tests. Use Zod-validated injected configuration. Retain the phase review gate before starting the next phase.
