# 09 — Diagram Plan, Source Files and Review Gates

See the [diagram index](diagrams/README.md) for Phase 1 sources.

## 1. Required vs recommended diagrams

| Sequence | Diagram | Source expectation | Suggested tool | Path to generate |
|---|---|---|---|---|
| 1 | **Use Case Diagram** | `[A]` `[R]` **mandatory** | PlantUML | `docs/diagrams/01-use-case.puml` |
| 2 | **ERD** | `[A]` `[R]` **mandatory** | DBML / dbdiagram | `docs/diagrams/02-erd.dbml` |
| 3 | **Microservices Architecture Diagram** | `[A]` `[R]` **mandatory** | Structurizr C4 / Mermaid | `docs/diagrams/03-architecture.mmd` or `workspace.dsl` |
| 4 | Domain / Context Map | `[P]` strongly recommended for DDD | Mermaid / PlantUML | `docs/diagrams/04-context-map.mmd` |
| 5 | Payment State Machine | `[P]` strongly recommended | Mermaid | `docs/diagrams/05-payment-state.mmd` |
| 6 | Payment Sequence Diagram | `[P]` strongly recommended | Mermaid | `docs/diagrams/06-payment-sequence.mmd` |
| 7 | Concurrency / Transaction Flow | `[P]` strongly recommended for defense | Mermaid | `docs/diagrams/07-concurrency.mmd` |
| 8 | Deployment Diagram | `[P]` for operation/demo | C4 / Mermaid | `docs/diagrams/08-deployment.mmd` |

**Rule:** Diagrams must reflect *implemented* service/process and schema ownership. Update source diagrams after architectural changes. Never submit a diagram that shows an atomic cross-database transaction without explaining its distributed coordination.

## 2. Review checks

Use Case shows the payer, full tuition workflow and external email provider. ERD groups Banking and University databases with opaque cross-system references. Architecture and context map show direct HTTP integration. Payment states distinguish authorization, pending debit, confirmed success and reversal. The sequence shows each local commit and recovery by inquiry or replay. See the [diagram index](diagrams/README.md).

## 7. Diagram completion checks

- [ ] Source code committed, not screenshot only.
- [ ] All symbols and relationships have a legend or clear names.
- [ ] Mandatory actor, use case, ERD and service components present.
- [ ] No incorrect request-response direction.
- [ ] Data ownership matches migrations and implementations.
- [ ] Cross-service calls are explicit; cross-DB commits are not falsely atomic.
- [ ] Diagrams exported PNG/SVG for slides/report after review (keep source).
- [ ] Each diagram can be explained in under two minutes and serves a distinct purpose.
