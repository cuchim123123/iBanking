# AI Agent Working Agreement & Engineering Standards — iBanking Tuition Payment

> **Mandatory Agent Instruction File**: This document governs all architectural and implementation activities across this repository. It must be consulted and strictly adhered to during every coding step.

---

## 0. First Action in Repository

1. Inspect repository tree, package manager, existing tasks, tests, `git status`, uncommitted changes, and architecture files. Never overwrite unrelated existing work.
2. Read `README.md`, `docs/00-source-analysis.md`, `docs/01-srs.md`, `docs/02-business-rules-and-open-decisions.md`, `docs/03-architecture-and-boundaries.md`, `docs/05-engineering-standards.md`, `docs/codebase-issues-and-architectural-audit.md`, and `PROGRESS.md`.
3. Output brief analysis: current state, next milestone, missing decisions, risks, exact proposed file changes, and tests.
4. Stop and ask the user **before introducing or assuming any feature, system design, or business rule**. Do not guess.
5. Refactor and implement **incrementally**: report before-and-after comparisons after each pass with concise descriptions of changes.

---

## 1. Architectural & Engineering Principles

### Clean / Hexagonal Architecture (Ports and Adapters)

- **Source-code dependencies point inward**:
  ```
  Interfaces (HTTP Controllers, CLI)  ──► Application (Commands/Queries/Ports) ──► Domain (Entities/VOs)
  Infrastructure (Prisma, SMTP, Web)  ──►
  ```
- **Inbound Adapters (HTTP Controllers)**: Thin. Responsibilities are strictly limited to input parsing via `ZodValidationPipe`, route authentication via `JwtAuthGuard`, dispatching Commands/Queries, and mapping HTTP response codes. No business calculations, no manual parsing in method bodies, no direct SQL/DB calls.
- **Application Layer (Use Cases)**:
  - Defines **Ports** (`*.port.ts`) as abstract TypeScript interfaces, exposed via unique Symbol injection tokens (e.g., `export const PAYMENT_REPOSITORY_PORT = Symbol('PAYMENT_REPOSITORY_PORT')`).
  - Command Handlers coordinate business use cases: load aggregate via repository port, invoke domain methods on aggregate ("Tell, Don't Ask"), and commit changes inside a transactional `UnitOfWorkPort`.
  - **No "Abstraction Theater"**: Command handlers must not be 2-line wrappers that delegate orchestration to infrastructure stores. The handler owns the use-case lifecycle.
- **Infrastructure Adapters**: Implement application ports (e.g., `PrismaPaymentRepository` implements `PaymentRepositoryPort`). No business logic or state transitions belong in infrastructure adapters.

### Rich Domain-Driven Design (DDD) & "Tell, Don't Ask"

- **Pure Domain**: Zero framework dependencies (`@nestjs/*`, Prisma, ORM decorators, HTTP libraries, I/O). Domain code is pure, deterministic TypeScript.
- **Entities & Aggregates**:
  - Private constructors.
  - Creation through static factory methods with strict invariant assertion guards (`create()`, `reconstitute()`).
  - **Encapsulation & Immutability**: No public property setters. Do not hold mutable sub-objects that are mutated in place (`state.status = ...` is forbidden).
  - State transitions return a new instance or transition internal private fields deterministically through domain methods.
- **"Tell, Don't Ask"**:
  - Never query anemic state to make decisions outside the aggregate (e.g., `if (invoice.status === 'PAID') ...` in a store is a violation).
  - Tell the aggregate root to execute the business action and let it enforce its own invariants (e.g., `operation.decide(obligation, currentTime)`).
- **First-Class Value Objects (VOs)**:
  - Eliminate **Primitive Obsession**. Amounts are `Money` (integer VND `bigint`, arithmetic methods, non-negative assertions, no floating-point arithmetic).
  - Strongly-typed identifier wrappers / branded types (`StudentId`, `PaymentId`, `InvoiceId`, `IdempotencyKey`).
- **No Domain Logic in Database Stored Procedures**: Core financial invariants, ledger postings, and state rules belong in the pure Domain and Application layers, not in PL/pgSQL functions.

### CQRS (Command Query Responsibility Segregation)

- Separate Command Handlers from Query Handlers at the code level.
- **Commands**: Coordinate state mutation via rich domain aggregates through `UnitOfWorkPort`.
- **Queries**: Read directly from read DAOs returning optimized Read DTOs. Financial reads use the authoritative PostgreSQL database.
- Code-level CQRS on the same financial database; no unnecessary event sourcing or extra read-replica databases.

### SOLID Principles

- **SRP (Single Responsibility)**: One class/module has one reason to change. No monolithic God-classes (`SettlementStore` doing locks, outbox, stored procs, and HTTP parsing is an anti-pattern).
- **OCP (Open/Closed)**: Extend via interfaces, polymorphic handlers, or strategy patterns without mutating stable core logic.
- **LSP (Liskov Substitution)**: Adapters strictly satisfy port contracts; in-memory test adapters must behave identically to Prisma production adapters.
- **ISP (Interface Segregation)**: Small, role-specific ports (`PaymentRepositoryPort`, `IdempotencyPort`, `UnitOfWorkPort`) over bloated mega-interfaces.
- **DIP (Dependency Inversion)**: Application defines ports; infrastructure implements them. Inject dependencies using NestJS tokens (`@Inject(PORT_TOKEN)`).

### Configuration & Environment Management

- **Never call `process.env` directly** in application or domain code.
- Parse and validate environment variables at bootstrap using **Zod**.
- Inject typed configuration via NestJS DI (`AppConfigService` or `SERVICE_CONFIG`).
- Zero hardcoded ports, hostnames, credentials, or cluster IDs. Safe development defaults in `.env.example`.

---

## 2. Tooling & Technology Stack

- **Runtime**: Node.js active LTS (`>=22.x`), pnpm workspaces.
- **Framework**: NestJS (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`).
- **Persistence**: **Prisma ORM** (`@prisma/client`, `prisma`), independent `schema.prisma` per service boundary, type-safe queries, transactional unit of work via `prisma.$transaction`.
- **Testing**: **Vitest** multi-project runner with `@swc/core` and `unplugin-swc`. Unit tests colocated with source code (`*.spec.ts`).
- **Validation**: **Zod** (`zod`) schemas at boundaries, standard NestJS `ZodValidationPipe`.
- **Formatting & Linting**: ESLint 9, Prettier (`.prettierrc`), TypeScript strict mode (`strict: true`).

---

## 3. Implementation & Refactoring Discipline

1. **Pause for Review**: Stop at the end of each pass, present before-and-after comparison, and obtain user confirmation before progressing.
2. **Never Guess or Assume**: Stop immediately on architectural uncertainty, business ambiguity, or missing requirements. Present clear options with trade-offs.
3. **No Unapproved Infrastructure**: Redis, Kafka brokers, CDC, and external gateways require explicit approval. Use PostgreSQL transactional outbox / worker queues.
4. **Preserve Money Invariants**:
   - `INV-001`: Balances nonnegative; active holds remain covered until capture or release.
   - `INV-002`: At most one successful settlement per canonical tuition debt.
   - `INV-003`: Exactly one double-entry debit in ledger per successful payment.
   - `INV-006`: OTP single-use, 5-minute maximum TTL, active codes globally unique.
5. **Quality Gates before completing each task**:
   - `pnpm lint`: 0 errors.
   - `pnpm typecheck`: 0 TypeScript errors across all workspace packages and apps.
   - `pnpm test:unit`: 100% passing tests on TypeScript sources.
   - Update `PROGRESS.md` with touched files, tests, and next actions.
