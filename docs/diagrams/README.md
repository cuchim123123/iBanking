# Architecture diagram set

Accepted Phase 1 design under [ADR-0006](../adr/0006-hold-first-async-university-settlement.md). These are design views. The repository has no deployed payment runtime.

## Inventory and coverage

| Review area | Editable sources | What changed and what to inspect |
|---|---|---|
| Context and ownership | [04 System context](04-context-map.mmd) | Replaced the small context sketch with C4 L1. Shows owners, actors and trust boundaries. Covers 1, 20. |
| Containers and contracts | [03 Containers](03-architecture.mmd) | Expanded the architecture sketch into C4 L2 with APIs, workers, queues and HTTP interactions. Covers 2, 20. |
| Components | [07 Banking](07-banking-components.mmd), [08 University](08-university-components.mmd) | Added C4 L3 views of command, query and orchestration responsibilities. Covers 3. |
| Runtime | [09 Deployment](09-deployment.mmd) | Added target runtime and scaling boundaries. Covers 4. |
| Business use cases | [01 Use cases](01-use-case.puml) | Retained assignment scope. Exposed payment status and made receipt conditional on success. Covers 5. |
| Payment workflow | [06 End-to-end](06-payment-sequence.mmd) | Expanded to include lookup, authorization, hold, callback, status and receipt. Covers 6. |
| Lifecycle | [05 Banking states](05-payment-state.mmd), [10 University states](10-university-state.mmd) | Separated payment and hold lifecycles from University operation state. Covers 7, 8. |
| Financial effects and boundaries | [11 Ledger flow](11-ledger-flow.mmd), [12 Local transactions](12-local-transactions.mmd) | Added balance equations and durable handoffs. Covers 9, 11. |
| Races and duplicate processing | [13 Concurrency](13-concurrency.mmd), [14 Replay](14-idempotency.mmd) | Added both mandatory races and a clearly labelled cross-bank stress case. Shows stable IDs and safe replay. Covers 10, 12. |
| Failure recovery | [15 Critical faults](15-failure-sequence.mmd), [16 Work lifecycle](16-work-lifecycle.mmd), [17 Durable closure](17-closure-reconciliation.mmd) | Consolidated retry, leases, fencing, inbox, deadline and reconciliation. Covers 13–16. |
| Overload | [18 Backpressure](18-backpressure.mmd) | Added admission and protected drain paths. Covers 17. |
| Data models | [02 Canonical DBML](02-erd.dbml) | Retained a single editable schema and rendered separate [Banking](previews/02-banking-erd.svg) and [University](previews/02-university-erd.svg) views. Covers 18, 19. |
| Conditional evolution | [19 Internal Kafka](19-kafka-evolution.mmd), [20 History projection](20-history-projection.mmd) | Added optional scale-out, freshness routing and recovery. Covers 21–23. |

[Rendered SVG previews](previews/README.md) pair with these editable sources. C4 views use Mermaid with explicit system/container/component labels. Deployment boxes denote operational boundaries. Each ACID box denotes a single database transaction. Sequence arrows distinguish requests from replies and callbacks. The ERD previews omit column types for legibility. DBML and the persistence specification carry types and constraint details.

## Consistency review

- The [API contracts](../06-api-design.md) govern HTTPS operations. A University 202 means durable queue admission. Banking reports Succeeded only after matching durable acceptance and committed capture.
- The [persistence protocol](../07-data-and-concurrency.md) governs fencing. University decides under locks, and closure can create a tombstone before a delayed submit. Unknown outcomes retain funds. A posted journal and successful receipt belong to Banking.
- Payment status and balance read Banking authority. Public history lists posted tuition transactions. University lookup and status read University authority. Cross-system IDs are opaque.
- The one-bank scope governs the assignment. The cross-bank lane tests the University uniqueness guarantee under independent hypothetical submitters. No interbank account, transfer, or additional system is proposed.
- Kafka and a dedicated history database are conditional. Capacity, clock-skew and escalation budgets need production measurement. The persistence specification's launch timings are proposed defaults. No deployment instance count is prescribed. See the [technical review](../architecture-diagrams-technical-review.md) for the verification cases. [ADR-0007](../adr/0007-financial-failover-safety.md) defines the approved failover policy. [Production HA options](../postgresql-ha-and-recovery-review.md) remain under evaluation.
