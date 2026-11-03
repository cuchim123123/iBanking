# Proposal — History projection and student metadata cache

**Status:** Proposed for review. ADR-0001 through ADR-0004 govern the baseline.

## Recommendation

| Technology | Scope | Adoption gate |
|---|---|---|
| PostgreSQL | Payment owns the authoritative invoice, wallet, ledger, payment state and history, OTP, idempotency and outbox. Academic Directory owns student data in its database. | Baseline. Measure the indexed, payer-scoped history query and the MSSV lookup before adding stores. |
| Kafka | Post-commit history event transport if the projection is approved. | Use Kafka as specified for the projection. Provision it when a replay or independent consumer requirement justifies a stream. Preserve the existing HTTP receipt flow. |
| MongoDB | Rebuildable history projection owned by the Payment context. Start with shadow reads. | Defer until PostgreSQL profiling shows meaningful history load on the financial database, or a separate history use case needs independent scaling or denormalized reads. |
| Redis | Cache only display metadata inside the Academic Directory read adapter. | Defer until repeated MSSV lookups show a meaningful hit rate and measurable latency or database-load benefit. Evaluate separately from the projection. |

The current history DTO is a small, stable projection of committed records. An index aligned with payer and descending completion time/payment ID is the first optimization. A separate store adds a broker, relay and projector lifecycle, schema evolution, monitoring and rebuild procedures. Redis adds a network round trip on misses and may save little on seeded, indexed data.

## If the history projection is approved

- Commit an immutable, versioned history event intent in the same PostgreSQL transaction as settlement. Use separate delivery tracking from the receipt intent. Include an event ID, payment ID, opaque payer ID, invoice ID, exact VND amount and completion time. Keep email, credentials, OTP and tokens out of the event. The relay publishes only committed intents and marks them delivered after Kafka acknowledges.
- Key Kafka messages by payer ID. Kafka orders records as appended within a partition, so parallel relay workers can still publish in a different order from database commits. For immutable successful payment entries, sort by completion time and payment ID. If mutable events are introduced, define version and ordering rules first.
- A Payment-owned worker validates event schema and writes one document per payment with an idempotent upsert. Acknowledge the Kafka offset only after the MongoDB write is durably acknowledged. Commit offsets only through the contiguous processed prefix of the partition. A crash after the write can replay the event safely. Use bounded retries and quarantine poison messages with alerts. Quarantined gaps invalidate any claim of projection completeness until repaired.
- Keep all existing public history and settlement reads on PostgreSQL during shadow operation. Compare projected and authoritative pages without serving shadow results to users. MongoDB session settings cannot make an event appear before the worker writes it. For any future public cutover, prove per-payer coverage through an authoritative commit watermark, including gaps, or serve the entire page from PostgreSQL. Route to PostgreSQL on unknown freshness, outage, rebuild or cursor incompatibility. A recent event timestamp or Kafka lag alone cannot prove that the outbox and projector delivered a particular settlement. Keep the public history contract on PostgreSQL until this guarantee is designed and verified.
- Monitor oldest unpublished outbox age, consumer lag, commit-to-projection time, failures, gaps and reconciliation mismatches. Rebuild into a new collection and validate against PostgreSQL. If Kafka retention cannot cover the rebuild, take a consistent PostgreSQL snapshot with a verified catch-up boundary, reconcile and switch only after validation. Use the authoritative source throughout a rebuild.
- Keep publisher, consumer and MongoDB DAO in infrastructure, behind application ports. The worker has no financial command role. Kafka, MongoDB and Redis availability never gate settlement or the two PostgreSQL concurrency invariants.

## If the Redis cache is approved

- Implement cache-aside in the Academic Directory DAO. Cache positive display DTOs keyed by normalized MSSV and a namespace/schema version. Keep tuition, paid status, wallet, financial history, OTP, authentication and idempotency out of Redis. Resolve authoritative eligibility from owned records.
- Use a short configurable TTL with jitter and a small Redis timeout. Fall back to the indexed Academic Directory database on misses, timeouts or cache errors. Use per-key request coalescing if measurement shows stampedes. Redis eviction and restart become cache misses. Avoid negative caching initially.
- If student records gain a write path, invalidate after the owning database commits. A racing fill can restore an older DTO after invalidation. TTL limits stale entries after insertion but cannot guarantee read-your-writes. Use version-aware fills or bypass the cache when immediate freshness is required. Use namespaced keys and rotate the namespace after dataset resets.
- Track cache hit rate, database and endpoint p95 latency, fallback traffic and stale reads. Compare against the uncached baseline with realistic key popularity and a Redis outage. Keep cache configuration Zod-validated and injected via NestJS DI.

## Review and evidence

Before changing any accepted design, agree on a measurable benefit, acceptable display-data staleness, recovery goals and owner for each operational component. For a projection pilot, test lost acknowledgments, duplicate events, relay and consumer restarts, out-of-order delivery, poisoned messages, retention gaps and rebuilds. Verify fresh API reads after settlement while the worker is paused and while Kafka or MongoDB is unavailable. For a cache pilot, test update/fill races, Redis downtime, expiry, eviction and fallback load. Re-run both real PostgreSQL races for any implemented design change.

Primary references: [Apache Kafka delivery semantics](https://kafka.apache.org/40/design/design/), [MongoDB causal consistency](https://www.mongodb.com/docs/manual/core/causal-consistency-read-write-concerns/), [Redis cache-aside](https://redis.io/docs/latest/develop/use-cases/cache-aside/).
