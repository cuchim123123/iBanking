# Comprehensive Codebase & Architectural Audit: iBanking Tuition Payment

> **Target Codebase**: `f:\Desktop\iBanking`  
> **Gold Standard Reference**: `e:\SOA-Seminar-Kafka`  
> **Date**: 2026-11-05  
> **Status**: Comprehensive Analysis & Remediation Plan

---

## 1. Executive Summary

An exhaustive analysis of the `iBanking` codebase and its documentation reveals a severe divergence between **written architectural intent** and **actual implementation reality**.

While the specifications in `docs/` (`04-ddd-and-cqrs-model.md`, `05-engineering-standards.md`) and `AGENTS.md` explicitly mandate **Clean/Hexagonal Architecture, Rich Domain-Driven Design (DDD), Code-Level CQRS, pure domain models, and strict separation of concerns**, the existing implementation exhibits widespread anti-patterns:

- **"Abstraction Theater"**: Command handlers are 5-to-10 line empty pass-throughs that delegate directly to bloated infrastructure stores.
- **Transaction Scripts in Infrastructure Adapters**: Infrastructure stores (`PaymentStore`, `SettlementStore`, `ConfirmationStore`) function as monolithic God-classes executing raw SQL, orchestrating transactions, evaluating business invariants, and managing state transitions.
- **Absent & Anemic Domain Layers**: Two entire subsystems (`customers` and `university-tuition`) have **no domain layer at all**. The single domain aggregate in `banking/payments` (`Payment`) is an anemic, mutable state-holder lacking Value Objects, suffering from Primitive Obsession, and mutating its own internal state directly.
- **Database Leakage of Business Logic**: Core financial invariants (such as double-entry journal balance capture) were pushed into a raw PostgreSQL stored procedure (`post_tuition_capture`) in migrations instead of being driven and validated by the domain aggregate.
- **Broken Monorepo & Tooling Setup**: Monorepo workspace configuration is incomplete (`packages/` is omitted from `pnpm-workspace.yaml`); neither `packages/contracts` nor `packages/runtime` contains a `package.json`; imports rely on brittle relative paths (`../../../../../packages/runtime/config`); there is no Vitest or modern TypeScript test framework (tests are precompiled `.mjs` files running against `dist/` via `node --test`).
- **NestJS Anti-Patterns**: Idiomatic NestJS features (Pipes, Guards, Filters, Interceptors) are completely ignored in favor of manual procedural checks in controller bodies (`authenticatedPayer()`, `zodSchema.safeParse()`, manual `apiError` throws, dynamic anonymous `Symbol(operation)` injection tokens).

In contrast, the reference project **`SOA-Seminar-Kafka`** exemplifies a clean, production-grade architecture: strict bounded contexts, rich immutable domain entities with factories and invariant guards, ports defined by the application layer with Symbol injection tokens, thin controllers with `ZodValidationPipe`, Prisma type-safe database persistence, and an enterprise developer experience (Vitest multi-project runner, SWC, Prettier, Husky, Commitlint).

---

## 2. Side-by-Side Architectural Comparison

| Dimension                         | Reference Standard (`SOA-Seminar-Kafka`)                                                                                                                                                   | Current State (`iBanking`)                                                                                                                                                               | Impact / Severity                                                                                               |
| :-------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **Monorepo Structure**            | Strict `pnpm-workspace.yaml` (`apps/*`, `packages/*`). Clean package exports (`@lab/contracts`, `@lab/observability`).                                                                     | Broken workspace (`apps/*` only; `packages/` excluded). Packages have no `package.json`.                                                                                                 | **Critical**: High coupling, fragile relative imports (`../../../../..`), cannot publish or isolate packages.   |
| **TypeScript Config**             | Root `tsconfig.base.json`, per-app `tsconfig.json` & `tsconfig.build.json`.                                                                                                                | Single monolith `tsconfig.services.json` compiling all services into root `dist/`.                                                                                                       | **High**: Slow builds, leaky build scopes, no independent compilation boundaries.                               |
| **Testing Pipeline**              | Root Vitest runner (`vitest.config.ts`) using `@swc/core` and `unplugin-swc`. Unit tests (`*.spec.ts`) colocated with code.                                                                | No test framework. Unit tests are compiled `.mjs` files in `tests/` importing from `dist/` running on `node --test`. Integration tests are bash/docker exec scripts.                     | **Critical**: Developer friction, cannot run tests on TS directly, no watch mode, test compilation coupling.    |
| **Domain Modeling (DDD)**         | Rich pure domain entities (e.g. `Purchase`), private constructors, factory methods (`create`, `reconstitute`), invariant assertions (`assertNonEmpty`), immutability, pure domain methods. | Missing domain layer in 3 out of 4 modules (`customers`, `tuition-lookup`, `university-tuition`). `Payment` mutates internal state directly. Primitive obsession everywhere.             | **Critical**: Business logic scattered in SQL and stores; no encapsulation; illegal state transitions possible. |
| **Hexagonal Architecture**        | Strict inward dependencies: Domain $\leftarrow$ Application $\leftarrow$ Infrastructure/Interfaces. Ports declared in Application; adapters implement ports in Infrastructure.             | Inverted architecture: Handlers are thin pass-through wrappers. Massive transaction scripts and domain logic live inside Infrastructure Stores (`ConfirmationStore`, `SettlementStore`). | **Critical**: Tight coupling to PostgreSQL; domain and use cases cannot be tested in isolation.                 |
| **CQRS Implementation**           | Command Handlers coordinate Unit of Work, allocate sequences, enforce aggregate invariants, and persist outbox. Queries use read DAOs returning optimized Read DTOs.                       | Nominal CQRS: Handlers forward straight to store methods (`submit()`, `decide()`). Stores mix reads, table locks, business rules, and writes.                                            | **High**: Abstraction theater; boilerplate without the architectural benefits of CQRS.                          |
| **Dependency Injection**          | Abstract ports exposed with injection tokens (`UNIT_OF_WORK_PORT = Symbol(...)`). Handlers inject interfaces via `@Inject(TOKEN)`.                                                         | Handlers inject concrete classes (`SettlementStore`, `ConfirmationStore`) directly in module `useFactory`. Dynamic anonymous `Symbol(operation)` used in provider arrays.                | **High**: Violates Dependency Inversion Principle (DIP); impossible to substitute adapters or mock cleanly.     |
| **Framework Idioms**              | Inbound controllers use NestJS `ZodValidationPipe`, `CanActivate` Guards, and custom parameter decorators (`@CurrentUser()`).                                                              | Controllers manually parse Zod in every method body, manually call procedural auth check `authenticatedPayer()`, and manually manipulate response headers.                               | **Medium**: Repetitive boilerplate, bypassing NestJS lifecycle, high cognitive load.                            |
| **Data Persistence**              | Type-safe queries via Prisma ORM (`prisma.$transaction`, `PrismaService`), declarative migrations.                                                                                         | Homegrown raw SQL client (`pg.Pool`) with positional parameters (`$1, $2`), manual advisory lock migration runner, raw PL/pgSQL stored procedures.                                       | **High**: Lack of compile-time type safety for SQL; risk of runtime query bugs and migration race conditions.   |
| **Code Formatting & Git Quality** | Prettier, ESLint 9 flat config, Husky git hooks, Lint-Staged, Conventional Commitlint.                                                                                                     | ESLint only. No Prettier, no Husky, no commitlint, no automated git hooks.                                                                                                               | **Low**: Codebase style inconsistencies over time.                                                              |

---

## 3. Deep-Dive Codebase Issues

### 3.1. Monorepo & Package Architecture

#### Issue 1: Incomplete `pnpm-workspace.yaml` and Missing Package Manifests

In `f:\Desktop\iBanking\pnpm-workspace.yaml`:

```yaml
packages:
  - apps/*
```

- **Finding**: The `packages/` directory is **completely omitted** from `pnpm-workspace.yaml`.
- Neither `packages/contracts` nor `packages/runtime` contains a `package.json` file.
- As a result, pnpm does not recognize them as workspace packages. To import anything from `contracts` or `runtime`, services must use deep relative file crawling:
  ```typescript
  // In apps/banking/src/payments/payments.module.ts
  import { SERVICE_CONFIG, type BankingConfig } from '../../../../packages/runtime/config';
  import { Postgres } from '../../../../packages/runtime/postgres';
  ```
- **Comparison with Reference**: In `SOA-Seminar-Kafka`, `pnpm-workspace.yaml` defines:
  ```yaml
  packages:
    - 'apps/*'
    - 'packages/*'
  ```
  `@lab/contracts` and `@lab/observability` are proper packages with their own `package.json`, build scripts, and TypeScript configs, imported cleanly as `import { ... } from '@lab/contracts'`.

#### Issue 2: Monolithic Build Pipeline without Scoped tsconfig

- All backend services (`apps/banking`, `apps/university-tuition`) lack individual `tsconfig.json` files.
- The root `tsconfig.services.json` compiles everything simultaneously into a shared root `dist/` directory:
  ```json
  "include": [
    "apps/banking/src/**/*.ts",
    "apps/university-tuition/src/**/*.ts",
    "packages/runtime/**/*.ts",
    "packages/contracts/**/*.ts"
  ]
  ```
- Running `pnpm build:services` produces a cluttered tree in `dist/apps/...` and `dist/packages/...`.
- If one service has a type error, no service can be built.

---

### 3.2. Domain-Driven Design (DDD) & Domain Invariants

#### Issue 3: Complete Absence of Domain Layers in 3 out of 4 Features

- `apps/banking/src/customers`: **Has no `domain/` directory**. All business concepts (customer profile, account balances, password verification) are handled procedurally through `customer.dao.ts` and `authentication.ts`.
- `apps/banking/src/tuition-lookup`: **Has no `domain/` directory**. It acts as a raw HTTP relay to the university service.
- `apps/university-tuition/src/tuition`: **The entire University microservice has no `domain/` directory**. There are no entities representing `Student`, `TuitionObligation`, `Confirmation`, or `Settlement`.
- In `apps/university-tuition/src/tuition/infrastructure/confirmation.store.ts`, core business rules are written directly inside SQL transactions:
  ```typescript
  // apps/university-tuition/src/tuition/infrastructure/confirmation.store.ts
  if (now >= operation.accept_until) decision = closed;
  else if (!invoice) decision = { outcome: 'REJECTED', code: 'OBLIGATION_NOT_FOUND' };
  else if (invoice.status === 'PAID') decision = { outcome: 'REJECTED', code: 'ALREADY_PAID' };
  else if (invoice.version !== body.expectedVersion || invoice.amount !== body.amountVnd) {
    decision = { outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' };
  } else {
    // raw SQL updates
  }
  ```
  This is a textbook **Transaction Script** anti-pattern, violating DDD and Clean Architecture.

#### Issue 4: Mutable State & Primitive Obsession in the `Payment` Aggregate

In `apps/banking/src/payments/domain/payment.ts`:

1. **Direct State Mutation**:
   The `Payment` class holds a private reference to a mutable state object `state: PaymentState` and directly modifies its properties:

   ```typescript
   // apps/banking/src/payments/domain/payment.ts
   placeHold(deadline: Date) {
     const tuition = this.holdRequest();
     if (!tuition) throw new Error('Only an authorized payment can place a hold');
     this.state.status = 'AWAITING_UNIVERSITY'; // <--- DIRECT MUTATION
     return { ... };
   }

   verifyOtp(...) {
     ...
     challenge.failedAttempts++; // <--- DIRECT MUTATION
     ...
   }
   ```

   In true DDD (and in `SOA-Seminar-Kafka`'s `Purchase.entity.ts`), domain entities are immutable or strictly enforce transitions by returning new immutable instances or updating encapsulated private fields via explicit domain methods, never by mutating nested sub-objects.

2. **Severe Primitive Obsession**:
   - Money is represented as raw strings: `amountVnd: string`.
   - Identifiers are raw strings: `obligationId: string`, `bankId: string`, `paymentId: string`.
   - Despite `docs/04-ddd-and-cqrs-model.md` explicitly specifying Value Objects (`Money`, `StudentId`, `PaymentId`, `OtpCodeVerifier`), **not a single Value Object exists in the codebase**.

3. **Violation of Single Responsibility Principle (SRP)**:
   The `Payment` entity handles:
   - OTP challenge verification & attempt limits
   - Tuition obligation revalidation against University
   - Hold reservation & decline policies
   - University callback & terminal evidence matching
   - Double-entry settlement transitions
     This makes `Payment` a God-Aggregate doing the work of at least 3 distinct domain concepts.

#### Issue 5: Business Logic Leaked into Database Stored Procedures

In `apps/banking/migrations/0004_settlement.sql`, the core financial double-entry bookkeeping ledger operation is defined inside a PL/pgSQL function:

```sql
CREATE FUNCTION post_tuition_capture(target_payment uuid, target_journal uuid) RETURNS void
LANGUAGE plpgsql AS $$
...
  UPDATE accounts SET posted_balance_vnd = posted_balance_vnd - amount, reserved_vnd = reserved_vnd - amount
  WHERE id = payer_account AND role = 'PAYER' AND reserved_vnd >= amount;
  IF NOT FOUND THEN RAISE EXCEPTION 'Capture has no covered hold'; END IF;

  INSERT INTO journals (id, payment_id, operation) VALUES (target_journal, target_payment, 'CAPTURE');
  INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd)
  VALUES (target_journal, payer_account, -amount), (target_journal, posting_account, amount);
...
$$;
```

This bypasses application domain models, cannot be unit-tested without a live PostgreSQL instance, and splits financial invariants between TypeScript code and PostgreSQL stored procedures.

---

### 3.3. Hexagonal Architecture & Clean Architecture Violations

#### Issue 6: Infrastructure Stores Acting as Monolithic Orchestrators

In Clean Architecture:

- The Application Layer orchestrates use cases.
- Infrastructure Adapters merely implement ports (persisting data, calling network APIs).
- The Domain Layer computes rules.

In `iBanking`, the roles are completely inverted:

- **`PaymentStore` (`payment.store.ts`)**:
  - Implements `PaymentInitiationPort`.
  - In `issue()`, it executes a 45-line transaction: locks customer row, looks up account balance, runs financial affordability calculations, queries rate limiting window, generates UUIDs, generates 6-digit random OTP numbers, computes HMAC fingerprints, inserts into `payments`, inserts into `otp_challenges`, saves idempotency records into `operations`, and constructs mail payloads.
- **`SettlementStore` (`settlement.store.ts`)**:
  - 204 lines of procedural orchestration: locks payment rows, manages `obligation_guards`, reserves account balances, sets deadlines, inserts into `holds`, calls stored procedures, inserts into `outbox`, and handles quarantine records.
- **`ConfirmationStore` (`confirmation.store.ts`)**:
  - Contains 100% of University Tuition settlement, deadline, timeout, and status transition logic.

#### Issue 7: "Abstraction Theater" in Command Handlers

Because all logic was placed in the stores, the Application Command Handlers became pointless pass-throughs:

```typescript
// apps/university-tuition/src/tuition/application/commands/submit-confirmation/submit-confirmation.handler.ts
export class SubmitConfirmationHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'submit'>) {}

  execute({ bankId, paymentId, submission }: SubmitConfirmationCommand) {
    return this.confirmations.submit(bankId, paymentId, submission, false);
  }
}
```

```typescript
// apps/university-tuition/src/tuition/application/commands/decide-confirmation/decide-confirmation.handler.ts
export class DecideConfirmationHandler {
  constructor(private readonly confirmations: Pick<ConfirmationPort, 'decide'>) {}

  async execute({ paymentId }: DecideConfirmationCommand): Promise<'done'> {
    await this.confirmations.decide(paymentId);
    return 'done';
  }
}
```

These handlers provide zero orchestration, zero value, and serve only to create the illusion of Clean Architecture.

---

### 3.4. Dependency Inversion & NestJS Wiring Anti-Patterns

#### Issue 8: Concrete Class Injection instead of Port Tokens

In `apps/banking/src/payments/payments.module.ts`:

```typescript
{
  provide: FinalizePaymentHandler,
  useFactory: (store: SettlementStore, config: BankingConfig) =>
    new FinalizePaymentHandler(store, config.PARTNER_BANK_ID),
  inject: [SettlementStore, SERVICE_CONFIG], // <--- CONCRETE CLASS SettlementStore!
},
{
  provide: InitiatePaymentHandler,
  useFactory: (store: PaymentStore, tuition: UniversityTuitionClient, mail: OtpMailer) =>
    new InitiatePaymentHandler(store, tuition, mail, PAYMENT_TERMS_VERSION),
  inject: [PaymentStore, UniversityTuitionClient, OtpMailer], // <--- ALL CONCRETE CLASSES!
}
```

Handlers depend directly on concrete infrastructure classes (`SettlementStore`, `PaymentStore`, `UniversityTuitionClient`, `OtpMailer`). This directly violates the **Dependency Inversion Principle (DIP)**.

**Reference Comparison**: In `SOA-Seminar-Kafka`:

```typescript
// apps/producer-api/src/purchases/application/ports/unit-of-work.port.ts
export const UNIT_OF_WORK_PORT = Symbol('UNIT_OF_WORK_PORT');

// apps/producer-api/src/purchases/application/commands/create-purchase/create-purchase.handler.ts
@Injectable()
export class CreatePurchaseHandler {
  constructor(
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork: UnitOfWorkPort,
  ) {}
}
```

Ports are abstract TypeScript interfaces identified by unique injection tokens (`Symbol`), allowing seamless substitution between `PostgresUnitOfWorkAdapter` and `InMemoryUnitOfWorkAdapter`.

#### Issue 9: Anonymous `Symbol` Registrations in NestJS Modules

In `payments.module.ts` and `tuition.module.ts`:

```typescript
...Object.entries(workHandlers).map(([operation, createHandler]) => ({
  provide: Symbol(operation), // <--- DYNAMIC ANONYMOUS SYMBOL!
  useFactory: (db: Postgres, ...) => { ... },
}))
```

Using `Symbol(operation)` creates an unreferenced, ephemeral token each time the module is loaded. It cannot be looked up, injected elsewhere, or inspected by NestJS testing modules.

---

### 3.5. Presentation Layer & Controller Anti-Patterns

#### Issue 10: Manual Parsing, Validation, and Exception Throwing

Instead of leveraging NestJS `ValidationPipe` or a global `ZodValidationPipe` (as seen in `SOA-Seminar-Kafka`):

```typescript
// apps/banking/src/payments/interfaces/http/payment.controller.ts
@Post()
async initiate(
  @Headers('authorization') authorization: string | undefined,
  @Headers('idempotency-key') key: string | undefined,
  @Body() body: unknown,
  @Res({ passthrough: true }) response: ResponseHeaders,
) {
  const payerId = await authenticatedPayer(this.auth, authorization); // Manual auth!
  const { invoiceId, studentId, acceptedTermsVersion } = parse(initiateSchema, body); // Manual parse!
  const pending = unwrap(await this.initiateHandler.execute(...)); // Manual unwrap!
  response.setHeader('Location', '/api/v1/payments/' + pending.paymentId); // Manual header!
  return pending;
}
```

- Every controller method repeats identical manual parsing routines.
- Authentication is an ad-hoc function `await authenticatedPayer(...)` instead of an idiomatic `@UseGuards(JwtAuthGuard)` and `@CurrentUser()`.
- Error mapping is done via an arbitrary `unwrap()` function and custom `apiError()` throws instead of standard NestJS `HttpException` hierarchy or NestJS Exception Filters.

---

### 3.6. Persistence, Migrations & Database Access

#### Issue 11: Homegrown Raw SQL and Advisory Lock Migration Engine

In `packages/runtime/postgres.ts`:

- Employs a hand-rolled `pg.Pool` wrapper.
- All database queries are raw strings with positional `$1, $2` parameters.
- Query outputs are unsafely cast with TypeScript generics (`client.query<Account>(...)`).
- Implements a custom migration runner using filesystem reads and `pg_advisory_xact_lock`.
- **Reference Comparison**: `SOA-Seminar-Kafka` uses Prisma ORM:
  - Declarative schema in `schema.prisma`.
  - Type-safe auto-generated client.
  - Standardized migration engine (`prisma migrate`).
  - Zero SQL string concatenation or positional parameter hazards.

#### Issue 12: WorkRunner Polling Anti-Pattern & SQL String Interpolation

In `packages/runtime/work-runner.ts`:

```typescript
const [item] = await this.db.read<WorkItem>(
  `WITH candidate AS (
    SELECT id FROM ${this.table} WHERE status = 'PENDING' AND operation = ANY($1::text[])
      AND next_attempt_at <= clock_timestamp() AND (lease_until IS NULL OR lease_until <= clock_timestamp())
    ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE ${this.table} w SET claim_token = $2, lease_until = clock_timestamp() + $3 * interval '1 millisecond'
  FROM candidate WHERE w.id = candidate.id RETURNING w.id, w.payment_id, w.operation, w.attempts`,
  [this.operations, token, this.config.WORK_LEASE_MS],
);
```

- Interpolating `${this.table}` directly into raw SQL is a bad practice.
- Simulating a message broker via in-process Node.js `setTimeout` polling loops on the same PostgreSQL instance creates lock contention and connection pool starvation.

---

### 3.7. Testing Setup & Developer Experience

#### Issue 13: Absence of a TypeScript Unit Testing Framework

- **Finding**: There is **no Vitest or Jest setup** in `iBanking`.
- To test code, the project compiles TypeScript to JavaScript via `tsc`, then runs Node's built-in `node --test` against precompiled `.mjs` scripts in `tests/`:
  ```json
  "test": "pnpm build:services && node --test tests/config.test.mjs tests/customer-tuition.test.mjs tests/otp.test.mjs tests/payment-domain.test.mjs"
  ```
- **Consequences**:
  - You cannot run a single test on a TypeScript file without compiling the entire repository first.
  - No hot module reloading, no watch mode, no sourcemap-driven inline test debugging.
  - Unit tests are completely separated from the code they test rather than being colocated as `*.spec.ts`.
- **Comparison with Reference**: `SOA-Seminar-Kafka` provides:
  ```json
  "test": "vitest run",
  "test:unit": "vitest run --exclude \"**/*.integration.spec.ts\"",
  "test:integration": "vitest run integration --fileParallelism=false",
  "test:watch": "vitest"
  ```
  Fast, modern execution powered by SWC, with unit tests testing pure domain models and handlers with in-memory adapters.

---

### 3.8. Frontend Quality (`apps/web`)

#### Issue 14: Monolithic React Component & Lack of Architecture

In `apps/web/src/pages/dashboard.tsx`:

- A single 101-line component manages:
  - Account state
  - Balance state
  - Tuition lookup form state
  - Payment status polling
  - History pagination and cursor accumulation
  - Error state handling
- Uses unstyled raw HTML (`<section>`, `<p>`, `<form>`, `<button>`).
- Lacks modern data fetching abstractions (e.g. TanStack Query or SWR); uses manual `useEffect`-less imperative event handling with potential stale state race conditions.

---

## 4. Remediation Roadmap: Bringing `iBanking` to the Reference Standard

To bring `iBanking` to the exemplary level of `SOA-Seminar-Kafka`, the codebase must undergo a systematic refactor following these phases:

```
[Phase A: Monorepo & Tooling Baseline]
  ├── Fix pnpm-workspace.yaml (include packages/*)
  ├── Create package.json & tsconfig.json for @ibanking/contracts & @ibanking/runtime
  ├── Configure Vitest with SWC for TS unit testing
  └── Add Prettier, Husky, Lint-Staged
         │
         ▼
[Phase B: Rich Domain Model (DDD)]
  ├── Build Value Objects: Money (VND BigInt), StudentId, PaymentId, InvoiceId
  ├── Refactor Payment into a true Aggregate Root (Immutable, pure methods, no direct state mutation)
  ├── Introduce Customer & Account Domain Entities in banking/customers
  ├── Introduce Student & TuitionObligation Domain Entities in university-tuition
  └── Colocate pure unit tests (*.spec.ts) for all domain entities
         │
         ▼
[Phase C: Clean Hexagonal Architecture & Ports]
  ├── Define Application Ports in application/ports/ with Symbol tokens
  ├── Strip business logic and transactions OUT of infrastructure stores
  ├── Implement real Command Handlers coordinating Domain Entities & Unit of Work
  └── Move double-entry ledger capture logic from SQL stored proc into Domain/Application
         │
         ▼
[Phase D: Idiomatic NestJS Inbound Layer]
  ├── Implement ZodValidationPipe for controllers
  ├── Implement JwtAuthGuard & @CurrentUser() parameter decorator
  ├── Standardize NestJS ExceptionFilters & standard HttpException
  └── Clean up PaymentsModule & TuitionModule provider wiring
         │
         ▼
[Phase E: Testing & Verification]
  ├── Colocated unit tests for all handlers using in-memory port adapters
  ├── Integration tests testing PostgreSQL adapters with Vitest
  └── End-to-end flow verification against isolated Docker Compose
```

---

## 5. Conclusion

The current `iBanking` codebase suffers from an architectural dissonance: it has extensive, high-quality documentation in `docs/` describing DDD, Clean Architecture, and CQRS, but the actual code was written as a procedural transaction script packed inside infrastructure store files with empty pass-through handlers.

By following the patterns established in `SOA-Seminar-Kafka`—especially regarding package boundaries, rich immutable domain aggregates, abstract port tokens, and modern Vitest testing—the `iBanking` project can be transformed into a truly robust, maintainable, and architecturally pristine system.
