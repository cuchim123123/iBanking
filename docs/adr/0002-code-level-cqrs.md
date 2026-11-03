# ADR-0002 — Command repositories and query DAOs

**Accepted 2026-11-03**

Use NestJS CommandBus and QueryBus for business handlers. Command handlers coordinate pure TypeScript aggregate behavior through domain/application repository ports. An application-defined Unit of Work supplies transaction-scoped repositories. PostgreSQL adapters enforce concurrent preconditions with conditional writes, locks and constraints. ORM records stay inside infrastructure.

Query handlers call application-defined read ports and return purpose-built DTOs. Infrastructure DAOs can use SQL joins and projections within the owning database. They avoid aggregate hydration. Handlers have no concrete database client dependency.

Both paths initially use the same authoritative PostgreSQL database for each service. Banking balance, payment status and history read committed Banking records. Tuition status reads committed University records. An asynchronous history projection would require evidence that it preserves post-payment read consistency.

Keep domain free of I/O and framework dependencies, inbound adapters thin, and Zod configuration confined to bootstrap and injected via NestJS DI.
