# 05 — Mandatory Engineering Standards and Architecture Fitness Rules

> Source `[U]`: The user explicitly requires SOLID, DDD, CQRS, Clean Architecture, typed config, separation of bounded contexts and avoidance of specific anti-patterns. These are binding project standards even where not required by the lecturer.

## 1. Non-negotiable layer responsibilities

**Domain**

- Pure entities, VOs, policies and domain errors/events; no I/O, no ORM, no HTTP, no NestJS, no Redis, no RabbitMQ, no system clock calls in pure functions (inject time/input).
- Enforce domain invariants and legal state transitions; never rely on an ORM entity as a domain aggregate.

**Application**

- Commands, Queries, Handlers, use cases, transaction coordination, cross-aggregate orchestration, inbound authorization, ports/interfaces; thin DTO mapping when necessary.
- Handler executes **one business use case** and decides the transaction boundary. No broker/DB implementation imports.

**Infrastructure**

- PostgreSQL adapter, repositories, Unit of Work, outbound HTTP, SMTP, broker, config, observability, secure RNG/clock/hash adapters.
- No business policy hidden in controllers or transport DTOs. Infrastructure enforces concurrency preconditions via SQL and reports typed outcomes.

**Presentation / inbound adapters**

- REST controllers and message consumers parse/validate, authorize request principal as appropriate, dispatch command/query, map status/errors.
- No business calculation, direct SQL or arbitrary nested service calls.

## 2. SOLID rules

- **SRP:** Controllers translate HTTP ↔ use case; consumers translate event ↔ use case; each handler represents one meaningful use case.
- **OCP:** Add behavior via focused policies/strategies where actual variation exists; don't build strategy frameworks for a single branch.
- **LSP:** All adapters satisfy port contracts and typed failure semantics.
- **ISP:** Prefer small capability-specific ports over `EverythingRepository`.
- **DIP:** Inner layers declare ports, outer adapters implement them. DI through NestJS providers/tokens.

## 3. Configuration policy (strict)

- **No direct `process.env` outside a dedicated config bootstrap/adapter.** Parse environment values exactly once through **Zod**.
- Inject `AppConfigService` or named typed config tokens into all components; unit tests can inject typed test config.
- `.env.example` documents every tunable parameter with safe development defaults; secrets are empty/explicit placeholders (not real credentials).
- No hardcoded TCP ports, database URL, Kafka/broker cluster IDs, image references, external endpoint URLs, token lifetimes, OTP attempt limits, or magic strings in business code.
- If Docker image version/name is configurable, reference `.env`/Compose variables; pin intended local default versions in `.env.example`.
- Domain constants that **are business rules** (e.g. full tuition only, maximum OTP TTL 300s) may be explicit validated policy constants; do not dilute a mandated rule into arbitrary configuration.

## 4. NestJS + CQRS contract

- Use typed Command/Query handlers with explicit NestJS DI binding over role-segregated ports (`PaymentHistoryReadPort`, `UnitOfWorkPort`) so adapters swap cleanly between Banking PostgreSQL fallback and the consolidated MongoDB Replica Set (`rs0`) CQRS projection approved under [ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md).
- One request may dispatch a high-level command; it must not dispatch multiple independently committing commands inside an atomic financial operation.
- Handler → injected ports → UnitOfWork transaction; no import from `infrastructure` into `domain` or `application`.
- Keep NestJS decorators, Zod HTTP schemas and serialization at the outer boundary; database constraints enforce invariants.
- Use stable typed error codes and discriminated unions or exceptions with a single mapping layer; avoid deep nested if/else ladders.

Command handlers use aggregate behavior and domain/application repository ports. Multi-repository writes share one Unit of Work with transaction-scoped adapters. Query handlers use separate application read ports implemented by infrastructure DAOs and return purpose-built DTOs. Keep SQL, joins and ORM clients in infrastructure. Financial reads use the same authoritative database.

## 5. Service and data isolation

- Each service owns its DB/schema and migrations. Sharing one PostgreSQL _instance_ is fine for Docker, but no cross-service direct SQL or join.
- No cross-context imports of entities, handlers or repositories. Share only versioned contract schemas/primitives and carefully scoped cross-cutting utilities.
- Integration events have explicit type, version, eventId, correlationId, timestamp and validated payload.
- Financial state updates belong to financial owner; notification adapters never update wallet/invoice state.

## 6. Duplicates, idempotency, errors

- Avoid copy-paste validation/business logic; reusable abstraction must have a coherent purpose. Do not create a gigantic `common/` dumping ground.
- Implement **idempotency where business effects occur**, enforced by persistence uniqueness/atomicity, not just API gateway cache.
- Treat unexpected exceptions as failures that roll back the DB transaction. Log safe context, never log OTPs/passwords/JWTs.
- Distinguish retriable infrastructure failures from permanent business rejections.
- Use optimistic/atomic SQL or explicit locking deliberately and document ordering; never claim an application-level `if` check prevents a concurrency race.

## 7. Repository layout

Each deployable keeps a small entry point and an app module. Organize business code by feature with `domain/`, `application/{commands,queries,ports/{dao,repositories,transactions,external}}/`, `infrastructure/{persistence/{dao,repositories,transactions,mappers},clients,messaging,security}/`, and `presentation/http/dto/` layers. Keep migrations with the service that owns the data.

Place each command use case in `application/commands/<use-case>/` with matching `<use-case>.command.ts` and `<use-case>.handler.ts` files. HTTP, CLI and queue adapters construct the command and invoke its handler. A worker lane invokes its own use case. Inside a transaction, tell an aggregate to perform the business operation and persist its resulting state through a repository port. Read DAOs return purpose-built DTOs.

| Location                            | Responsibility                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| apps/banking/src/customers          | Login, payer identity, profile and balances                                                                                          |
| apps/banking/src/tuition-lookup     | Banking lookup API and University HTTP client                                                                                        |
| apps/banking/src/payments           | Initiation, OTP, payment status and future settlement                                                                                |
| apps/university-tuition/src/tuition | Tuition-owned obligation/settlement + `student_snapshots` cache (migrating student CRUD to `apps/student-management` under ADR-0008) |
| apps/web/src                        | Entry point, app composition, pages, feature components and Banking HTTP client                                                      |
| packages/contracts                  | Shared wire validation and versioned terms                                                                                           |
| packages/runtime                    | NestJS bootstrap, typed config, PostgreSQL and operational HTTP plumbing                                                             |
| tests                               | Feature unit tests and cross-service Compose tests                                                                                   |

- pnpm workspace, TypeScript strict mode, NestJS, PostgreSQL, Zod, Vitest, Testcontainers, React, Docker Compose are **proposals** consistent with user experience.
- Use one formatting/linting policy, typecheck in CI, and disallow unsafe `any` at core domain boundaries.
- Validate incoming contracts at trust boundaries with Zod; DB constraints are additional protection, not redundant noise.
- Do not use provider-specific APIs from domain/application layers.

## 8. Definition-of-done for every implementation change

1. Change maps to a requirement ID or approved ADR.
2. Handler/controller separation, port implementation and ownership rules respected.
3. Tests written or extended; unit/integration tests pass relevant modules.
4. DB migrations updated if schema changed; no unreviewed destructive migration.
5. Contract docs and diagram updated if behavior/boundary changed.
6. User-visible errors handled; sensitive values never logged.
7. No unrelated files altered or preexisting uncommitted work overwritten.
8. `PROGRESS.md` updated with tests and next task.

## 9. Banned shortcuts

- Hardcoded secrets, ports, image identifiers, environment-specific URLs or magic strings.
- Fake "microservices" that are just folders in one process.
- Shared writable database tables across separately owned services.
- Business transactions completed through sequential non-atomic commits without recovery.
- In-memory locks as sole protection against concurrent requests across replicas.
- Raw SQL in controllers, email sends inside financial DB transaction, and event publishing before commit.
- Plaintext OTP storage, logging raw OTP, or assuming exactly-once SMTP email delivery.
- Empty stub handlers masquerading as completed features; TODOs without tracked issues.
