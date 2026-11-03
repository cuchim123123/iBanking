# ADR-0002 — Use-Case-Level CQRS with DDD and Clean Architecture

**Status: PROPOSED (directly aligned with user instruction)**  
**Drivers:** User's explicit requirement: DDD + CQRS + Clean Architecture, SOLID and dependency inversion.

## Decision

Apply Command/Query separation in NestJS application layer, with a shared authoritative PostgreSQL database for financial reads and writes. Controllers and broker consumers remain thin inbound adapters. Domain models/policies remain pure. Application defines ports and UnitOfWork; infrastructure implements them. Business transaction coordinates all financial updates in one high-level command handler.

## Why not full CQRS / event sourcing?

The assignment needs accurate queries and strongly consistent settlement. Separate read models and eventual consistency would add synchronization risk, with no corresponding rubric requirement. Outbox integration events may exist independently of CQRS.

## Consequences

- More files and explicit handlers than an ordinary CRUD service.
- Clean authorization, business orchestration and test seams.
- Domain/port fitness tests needed to prevent adapter leakage.
- No nested independent `CommandBus` dispatch to debit wallet and mark invoice PAID in separate commits.

## Fitness checks

- [ ] `domain/` imports no NestJS, ORM, broker or network adapters.
- [ ] `application/` imports port interfaces, not concrete SQL adapters.
- [ ] `presentation/` controllers do not manipulate database entities.
- [ ] Finance command handler invokes a single UoW for full settlement.
- [ ] Query handlers have no business-state-changing side effects.
