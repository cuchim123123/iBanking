# iBanking Tuition Payment — Production-Ready Clean Architecture & SOA Specification Pack

**Status:** Complete — Clean / Hexagonal Architecture, Rich Domain-Driven Design (DDD) across all business contexts (`payments`, `customers`, `tuition-lookup`, `university-tuition`), Role-Segregated Ports (`dao/`, `repositories/`, `transactions/`, `external/`), Hybrid Persistence (`Prisma` CRUD/DAOs + `pg` locking/queues), Transactional Encrypted OTP Outbox (`otp_outbox`), Isolated Service `tsconfig.build.json` Builds, Husky/Commitlint Hooks, Nginx Edge API Gateway, React Testing Library Specs, and Playwright Browser E2E Verification.
**Scope:** Simulated iBanking tuition-payment subsystem for TDTU, based on the three assignment screenshots and SOA Midterm Rubric (CS504070, Fall 2026, 10.0 target score).  
**Architecture & Standards:** Hexagonal Architecture (Ports & Adapters), Rich DDD ("Tell, Don't Ask"), Use-Case CQRS, Double-Entry Accounting (`INV-003`), Nginx Edge Reverse Proxy Gateway, and Typed Zod Configuration.

## Reading order (the agent MUST follow)

1. [`AGENTS.md`](AGENTS.md) — binding execution and coding contract.
2. [`docs/00-original-assignment-transcription.md`](docs/00-original-assignment-transcription.md) and [`docs/00-source-analysis.md`](docs/00-source-analysis.md) — original Vietnamese assignment and source analysis.
3. [`docs/01-srs.md`](docs/01-srs.md) — functional and non-functional requirements with acceptance criteria.
4. [`docs/02-business-rules-and-open-decisions.md`](docs/02-business-rules-and-open-decisions.md) and [`docs/decision-review.md`](docs/decision-review.md) — financial invariants and approval gates.
5. [`docs/03-architecture-and-boundaries.md`](docs/03-architecture-and-boundaries.md) — candidate microservices, ownership, ACID boundary, communication.
6. [`docs/04-ddd-and-cqrs-model.md`](docs/04-ddd-and-cqrs-model.md) — entities, aggregates, VOs, ports, command/query catalog.
7. [`docs/05-engineering-standards.md`](docs/05-engineering-standards.md) — non-negotiable code quality rules.
8. [`docs/06-api-design.md`](docs/06-api-design.md) — proposed REST contracts, errors, security.
9. [`docs/07-data-and-concurrency.md`](docs/07-data-and-concurrency.md) — schema constraints, atomic settlement, failure semantics.
10. [`docs/08-otp-and-reliability.md`](docs/08-otp-and-reliability.md) — OTP and email/outbox design.
11. [`docs/09-diagram-deliverables.md`](docs/09-diagram-deliverables.md) — diagram construction order and quality gates.
12. [`docs/10-testing-and-demo.md`](docs/10-testing-and-demo.md) — tests and observable proof of correctness.
13. [`docs/11-implementation-plan.md`](docs/11-implementation-plan.md) — phases, task dependencies, definitions of done.
14. [`docs/12-rubric-traceability.md`](docs/12-rubric-traceability.md) — coverage matrix and score caps.
15. [`PROGRESS.md`](PROGRESS.md) — implementation checkpoint, update after every completed unit.
16. [`docs/13-operations-runbook.md`](docs/13-operations-runbook.md) — inspect stalled work, reconcile terminal results and re-drive work.

## Source hierarchy

When requirements conflict, apply these rules and **do not silently invent a resolution**:

1. Written assignment (3 screenshots) for mandated business behavior.
2. Grading rubric (3-page PDF) for assessed deliverables and top-score extras.
3. User's explicit engineering rules (DDD, CQRS, SOLID, architecture, config).
4. Approved ADRs and recorded decisions.
5. Suggested implementation details in this pack (changeable after rationale).

Markers in these documents:

- `[A]` Explicit assignment requirement.
- `[R]` Explicit rubric requirement or grading expectation.
- `[U]` User-imposed engineering requirement.
- `[P]` Proposed default/engineering recommendation; **not** mandated by assignment.
- `[Q]` Open question/decision gate.
- `[D]` Implication derived from stated requirements, to be verified in design.

## Scope discipline

- This is a **simulation**. There is no requirement for real banking rails, payment processors, cash deposits, KYC, real-money settlement or user registration.
- The current runnable Compose baseline operates two PostgreSQL write systems (`banking-db`, `university-db`), Debezium CDC + Kafka KRaft (`kafka`, `debezium-connect`), async `banking-notification-worker`, external `banking-settlement-worker`, and `banking-projector` populating `banking-read-db`.
- Under the approved **Enterprise Scale-Out Plan ([ADR-0008](docs/adr/0008-student-context-and-mongodb-read-projection.md))**, **Student Management** is planned to separate into `student-db` (see [`docs/student-openapi.yaml`](docs/student-openapi.yaml)) while **MongoDB Replica Set (`rs0`)** supersedes `banking-read-db` to consolidate Banking, Tuition, and Student payment history (Phases 9A–9D in [`docs/11-implementation-plan.md`](docs/11-implementation-plan.md); not yet implemented in runtime code).
- Requirements are NOT a SQL schema. Architecture decisions must trace back to requirements and a passing test.
- Every service must have a clearly documented owner for each domain datum. No shared tables/ORM entities across services.
- Banking, Tuition Management, and Student Management independently own their write authorities under [ADR-0006](docs/adr/0006-hold-first-async-university-settlement.md) and [ADR-0008](docs/adr/0008-student-context-and-mongodb-read-projection.md). See the [editable diagrams](docs/diagrams/README.md) and [API contracts](docs/06-api-design.md).

## Run locally

Install Node.js 22.13 or newer on the 22.x line, pnpm 10.33.2, and Docker with Compose. From the repository root:

```powershell
Copy-Item .env.example .env
docker compose up --build --wait
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm seed:local
pnpm test:integration
```

For the local demo, sign in as **demo** with password **local-tuition-demo**, look up **DEMO001**, accept the terms and request a verification code. Read the code in Mailpit and verify it. Refresh payment status while it is Processing. On success the page refreshes the balance, tuition status and transaction history. The receipt appears separately in Mailpit after Banking commits the payment.

The defaults expose the Nginx Edge API Gateway at http://localhost:8080 (routing `/` to the web app, `/api/` to Banking, `/health/` to readiness probes, and `/mailpit/` to Mailpit UI). Direct services are also mapped for development: Web app at http://localhost:3100, Banking at http://localhost:3101, University at http://localhost:3102, and Mailpit at http://localhost:8125. If you already have a local `.env`, merge the additional settlement settings from `.env.example` before rebuilding. The services apply their own migrations on startup and use distinct database volumes, credentials and data networks.

Run integration tests in a disposable Compose project. They restart services and create payment fixtures. The suite expects an unpaid, seeded DEMO001 at the start. The seed command preserves existing rows.

Use `docker compose down` to stop the stack and retain local data. The example credentials and Vite preview server are for local use. For credentials containing reserved URL characters, use URL-safe development values in this Compose configuration.

## Code layout

Banking and University Tuition follow Hexagonal Architecture (Ports and Adapters). Core domain models and value objects (`Payment`, `Money`, `CustomerWallet`, `TuitionObligationSummary`, `TuitionObligation`, `ConfirmationOperation`) are pure TypeScript with zero framework dependencies. Application handlers coordinate domain models across role-segregated ports (`application/ports/{dao,repositories,transactions,external}/`), implemented by driver-explicit persistence classes (`Postgres*UnitOfWork`, `Prisma*UnitOfWork`, `Postgres*Repository`, `Prisma*Repository`, `Postgres*Dao`, `Prisma*Dao`), external HTTP clients (`infrastructure/clients/*.client.ts`), and genuine messaging/security adapters (`infrastructure/{messaging,security}/*.adapter.ts`). HTTP controllers, guards, and extracted Zod validation DTOs live under `presentation/http/`. Shared wire contracts live in `packages/contracts` and runtime infrastructure lives in `packages/runtime`. See the [engineering standards](docs/05-engineering-standards.md) for the folder map.

## Testing & Quality Gates

All static, unit, UI component, build, legacy, and live Docker Compose integration/race/operations/browser E2E suites pass 100% (live Compose suites require a running Docker Engine):

- `pnpm lint`: 0 ESLint errors.
- `pnpm typecheck`: 0 TypeScript errors across all workspaces (`tsc` + `@ibanking/banking` + `@ibanking/university-tuition` + `@ibanking/web`).
- `pnpm test:unit`: 45 Vitest test files / 153 unit, architecture fitness, and React UI component (`@testing-library/react`) tests passing.
- `pnpm test:legacy`: 15/15 Node test runner tests passing.
- `pnpm build`: Prisma Client generation (`@prisma/client-banking`, `@prisma/client-university`), isolated per-app project-reference service builds (`tsconfig.build.json`), and Vite web production bundle.
- `pnpm test:integration` (9 tests), `pnpm test:settlement` (18 race/fault tests), `pnpm test:operations` (4 recovery tests), `pnpm test:e2e` (1 headless browser full-flow E2E suite): run against live Docker Compose PostgreSQL 16 + Mailpit + Nginx gateway stack (`docker compose up -d --build && pnpm seed:local`).
