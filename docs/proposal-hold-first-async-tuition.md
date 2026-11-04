# Proposal — Hold-first tuition payments and asynchronous University confirmation

**Design rationale.** The accepted protocol is [ADR-0006](adr/0006-hold-first-async-university-settlement.md) and the [persistence specification](07-data-and-concurrency.md).

## Target design

Retain two independently owned systems. Banking owns payer accounts, holds, journal, OTP, workflow and transaction history. University owns the canonical obligation and its one settlement. Banking submits requests and queries outcomes over HTTPS. University sends authenticated callbacks. Banking starts with its existing PostgreSQL work queue and has a separate evolution path for internal Kafka and history reads.

Use **hold → capture or release**. Reserve funds and the Banking obligation guard together after valid OTP and University revalidation. Submit for asynchronous confirmation. Capture only on durable University acceptance. Release only on durable terminal rejection or proved non-dispatch. This removes the ordinary debit-and-reversal path and reserves the funds needed to honor a University acceptance. It still permits a short interval where University shows PAID and Banking shows Processing. Completion follows capture.

| Alternative | Assessment |
|---|---|
| Debit first | Simple to enforce locally. A slow University leaves a posted debit pending, and terminal rejection requires a compensating credit. |
| University confirms before any hold | Banking can lose the balance race after University marks PAID. Reject this ordering. |
| Banking hold plus asynchronous University confirmation | Recommended. Keeps funds unavailable during processing and avoids posting a debit on rejection. Requires durable outcome and hold lifetime rules. |
| University reservation or distributed commit | Consider only if product policy requires excluding even temporary competing holds across banks, or coordinating a different settlement contract. University atomic acceptance already prevents multiple captures under the proposed protocol. |

## Financial state and concurrency

- Banking keeps posted balance and a reserved amount. Available balance is posted less reserved. With a positive exact VND amount, one conditional row update reserves funds only if sufficient availability remains. Check reserved is nonnegative and does not exceed posted balance. Hold row, reservation counter, unique obligation guard and dispatch intent share one local commit. Roll back all on failure. All balance mutation paths honor existing holds. Reconcile reserved counters against active holds. A hold reduces availability and creates no posted customer debit.
- A stable obligation ID uniquely identifies the Banking guard. Same-bank attempts compete before dispatch, including accounts on separate Banking instances. Lock the attempt and enforce uniqueness in PostgreSQL. A losing attempt commits neither a hold nor dispatch work. Retain the successful guard for the obligation lifetime. Release a rejected guard in the same commit as its hold release.
- University serializes terminal decisions by authenticated bank and payment ID, pins the immutable request fingerprint and validates the current obligation ID, version, full amount and eligibility under a conditional OPEN update. A unique settlement per obligation protects different operation keys across all submitters. The approved assignment still uses one bank. If multiple banks use this same protocol, each can temporarily hold funds, but University selects one winner. Only that bank captures. Losers release on their own durable rejection. Excluding simultaneous holds across banks would require University-side coordination and a distinct policy decision.
- Capture under the payment and hold locks. Consume exactly the existing hold, decrease both posted and reserved by the same amount, write the balanced journal, record SUCCEEDED and enqueue receipt/history work in one Banking transaction. A capture uses the reserved amount and does not run a new available-balance eligibility check. Account lifecycle operations must preserve the ability to capture a valid hold. Release decreases only reserved, records FAILED and closes the hold. Unique payment posting and guarded transitions prevent repeated capture or release. Every journal posting uses exact amounts and enforces the two balancing entries through a controlled write path or deferred database enforcement.
- A local internal tuition posting account supplies the ledger's offset. It is a Banking accounting construct. This scope has no University destination bank account and models no interbank transfer or remittance. A balance invariant for payer accounts must be distinct from any posting-account sign convention.
- The customer sees **Awaiting verification**, **Processing**, **Succeeded**, **Failed**, or **Expired** when an unused OTP expires. An unresolved University result stays Processing. Show the amount currently unavailable alongside posted and available balances, without exposing internal operation names. After a terminal failure, show a plain-language reason and restore availability when release commits. The payment status endpoint shows attempts. Transaction history lists posted financial effects, so an internal reservation or release creates no transaction row. If the UI shows a pending payment, render it separately from posted history. A successful payment produces one posted tuition entry and a receipt after Banking capture commits.
- OTP remains bound to payer, attempt and the authorized terms. Consume it and record durable authorization under lock before creating the hold. Use trusted time after acquiring the challenge lock, enforce active-code uniqueness in PostgreSQL, and distinguish OTP expiry from the lifetime of an already authorized hold. The initiation crash and email delivery recovery rules still need the audit's OTP fixes.

## Asynchronous contract and recovery

| Operation | Contract |
|---|---|
| Submit | Idempotent PUT keyed by bank and payment ID with obligation, expected version, exact amount and immutable request identity. University commits the request and processing work before returning 202 with a status URI and polling guidance. Replay returns the same operation. A changed fingerprint is a conflict and goes to reconciliation. |
| Decide | University commits ACCEPTED or REJECTED and callback work together. ACCEPTED commits the unique settlement and PAID in that transaction. REJECTED is terminal and fences all delayed work for the operation. The status resource distinguishes QUEUED/PROCESSING, ACCEPTED and REJECTED. |
| Callback | Send the operation ID, request fingerprint, terminal outcome and stable event ID over authenticated HTTPS. Bind the sender and original request. Persist or process idempotently before acknowledging. Duplicate and delayed callbacks may arrive. A callback and inquiry use the same guarded outcome handler. Contradictory evidence goes to reconciliation. |
| Inquiry and export | Banking polls aged operations with bounded concurrency and backoff. A lost callback, lost submit response, 404 or timeout never implies rejection. Inquire or resubmit the same key. University provides a bank-scoped cursor export for two-sided reconciliation and retains terminal outcomes and fences through the replay and recovery horizon. |

Use University PostgreSQL work records for admission and processing. Bound queue depth and per-bank admission, return 429/503 with retry guidance when overloaded, and separate submission, inquiry and callback worker pools or capacity budgets. Banking limits outstanding dispatch work and new holds before exceeding University capacity. Persist retry schedules with jitter, rate limits, lease tokens and operator escalation. Protect the University inquiry path from retry storms. Alert on oldest queued operation, hold age, unresolved outcomes and callback delivery lag. Keep durable failed work available for audited re-drive. [Asynchronous request-reply pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/asynchronous-request-reply)

### Recovery and load shedding across both systems

| Handoff | Durable boundary and replay rule |
|---|---|
| OTP authorization → hold | Banking atomically consumes OTP and records authorization plus work. Replay by payer, operation and key with an immutable fingerprint. Apply admission control before new authorization and before a hold. Resolve existing-key replays even when new traffic is throttled. Expiring an unused OTP cannot cancel a committed authorization. |
| Hold → University submission | Banking commits guard, hold and dispatch intent together. Claim work in a short transaction with an expiring lease and unique claim token. Perform network I/O after commit. A crash or lost response replays the same University ID and body. Lease expiry never frees funds. |
| University admission → terminal decision | Commit deduplicated request and work before 202. Enforce queue limits on new requests while allowing same-key retries and inquiry. Commit one terminal outcome, any PAID transition and callback work together. A crash before this commit leaves the operation eligible for retry. A crash after commit replays its immutable outcome. |
| University callback → Banking outcome | Authenticate the sender and verify replay protection, event identity and immutable request binding. Acknowledge only after Banking commits a deduplicated inbox record and actionable work, or applies the complete transition atomically. Identical duplicates replay the acknowledgment. A changed payload under the same event ID is quarantined. Use inquiry to resolve missing, reordered or contradictory delivery. |
| Banking terminal posting → downstream delivery | Match the outcome to the held amount and operation under the attempt lock. Capture or release once, with journal and receipt intent on capture, and acknowledge work in the same transaction or replay safely. Version and publish history events from the same commit that posts the capture. Retry mail independently. |

For transient failures, persist retry time and count, apply exponential backoff with jitter, honor Retry-After and cap concurrency. Keep separate capacity budgets for new submissions, inquiry, callback receipt and terminal processing so queued work can drain during overload. Use queue age and outstanding held value alongside depth when admitting new work. A bounded retry budget controls automatic traffic. Exhausted work remains durable, visible to operations and eligible for audited re-drive. A terminal state requires matching business evidence. No timer, 404, overloaded response, or callback delivery exhaustion qualifies.

Reconcile both directions. Compare aged Banking holds and captures with University inquiry and a stable bank-scoped terminal result export. Compare University acceptances against Banking holds and captures, including after restore. Alert on accepted-but-uncaptured operations, terminal mismatches and outstanding holds beyond the agreed threshold. A repair replays an evidenced transition using the original key. If records contradict each other, quarantine and investigate. Define alert ownership, restore checkpoints and escalation targets before launch.

**Hold lifetime is the central decision.** Once dispatch is possible, the Banking clock cannot safely release a hold. A delayed request may already have been accepted or still be eligible. A hold can be released before dispatch only when Banking atomically closes the work and proves no worker was ever permitted to send. If the product requires a bounded acceptance window, University must enforce an acceptance cutoff under the same database lock as acceptance and return a durable closure result that fences delayed submission or processing. Even then, an outage can delay Banking's access to proof. The accepted design includes a University acceptance cutoff and durable closure. Until authoritative evidence arrives, retain ambiguous holds and alert operators. No automatic release based on age, retry exhaustion, missing result or HTTP errors.

```mermaid
sequenceDiagram
  actor P as Payer
  participant B as Banking
  participant U as University Tuition
  P->>B: Verify bound OTP
  B->>B: Commit authorization and durable work
  B-->>P: Processing and status URL
  B->>U: Revalidate canonical obligation
  B->>B: Commit guard, funds hold and submission intent
  B->>U: Submit stable payment operation
  U->>U: Commit operation and processing work
  U-->>B: 202 and status URL
  U->>U: Commit terminal outcome and callback intent
  U-->>B: Authenticated terminal callback
  opt Lost callback or response
    B->>U: Inquire or replay the same operation
  end
  alt Matching acceptance
    B->>B: Capture hold and commit success, history and receipt work
  else Matching terminal rejection
    B->>B: Release hold and guard, commit failure
  end
```

| Fault | Expected recovery |
|---|---|
| Crash after hold, before submit | Dispatch from committed work. Neither a duplicate hold nor a posted debit exists. |
| University processes after a timeout | Same-key inquiry or replay recovers the outcome. Keep hold until evidence arrives. |
| University accepts, Banking temporarily cannot capture | University PAID can coexist with Banking Processing. Funds remain reserved. Retry capture and escalate invariant failures. |
| Callback arrives before submit acknowledgment | Persist matching terminal outcome. Late 202 cannot regress the payment. |
| Worker lease expires during submit | Retry same immutable operation. Claim token fences acknowledgment of a newer lease. State predicates and unique posting enforce effect safety. |
| Restored databases disagree | Freeze conflicting records, reconcile by operation and settlement exports, and re-drive only actions supported by durable evidence. |

## Internal Kafka and history projection

**Banking financial work queue.** Start with PostgreSQL outbox/work records for commands that mutate the hold and for University HTTP dispatch. The database transaction owns the state transition and the work handoff. A broker cannot increase University throughput. Moving work to Kafka adds relay, partitioning, backlog management and another recovery boundary.

**Kafka adoption.** Add Kafka inside Banking if measured event fan-out, retention/replay or independent consumer throughput justifies it. Keep University on HTTPS. Publish versioned events only after Banking commit. Key by payer for payer-scoped history, carry stable event and payment IDs and a monotonic payment revision. Partition ordering follows publication order. Parallel outbox publishers can reorder source commits, so a projector must reject older revisions or apply complete versioned snapshots. A relay can re-publish after lost acknowledgment. A consumer applies idempotently and commits offsets after the store commits, through the contiguous processed prefix. Monitor outbox age, lag, poison gaps and replay capacity. Kafka delivery guarantees do not make writes to another database exactly once. [Apache Kafka design](https://kafka.apache.org/40/design/design/)

**History read store.** Begin with the authoritative payer-scoped PostgreSQL DAO, indexed for stable pagination. Retain a read port so a dedicated projector is an adapter change. If history traffic materially competes with financial writes, prefer a dedicated PostgreSQL projection with one versioned row per payment and a payer/time/payment index. The existing history has stable fields and simple access patterns. MongoDB becomes useful only if a justified document access pattern or independent scaling need outweighs the extra store. Redis adds little to payer-scoped, freshness-sensitive history here.

Run any new projection in shadow mode. Project posted entries from Banking commits. Keep payment attempt status on the authoritative status path. Receipt is queued from Banking's successful capture commit and does not wait for the history projector. Balance and payment status always read authoritative Banking state. To cut over public history, prove read-your-writes using authoritative payer coverage with gap detection or serve the whole page from the primary on unknown freshness, outage or rebuild. Use compatible cursor ordering. A last-event timestamp or small Kafka lag cannot prove a specific commit is visible. Rebuild from retained events or an authoritative consistent snapshot with a proven catch-up boundary, reconcile, then switch. Measure p95 latency, financial database contention and projected lag before adding infrastructure.

## Production scale and adoption gates

Treat **Kafka and a dedicated PostgreSQL history projection as the preferred scale-out path** if the expected production workload needs independent read capacity and replay. Adopt the projection before production if the production-scale test demonstrates the need. The initial transaction path can be implemented and proven with PostgreSQL first.

| Decision | Evidence to collect and go/no-go rule |
|---|---|
| PostgreSQL work queue versus Kafka | Benchmark peak admissions, queue claims, outbox insert/cleanup, WAL, lock waits and commit p95/p99 while University is slow. PostgreSQL keeps transactional scheduling close to financial state. Use short batch claims and inspect vacuum and index churn. Kafka earns its operational cost when durable replay and multiple independent consumers or sustained event traffic can no longer meet targets economically with database polling. Keep University dispatch governed by its capacity in either case. |
| Primary history versus projection | Test realistic account-history depth, pagination and concurrent logins alongside capture and release. Compare indexed primary p95/p99, I/O and lock/CPU headroom with a separate PostgreSQL projection. Use the dedicated store when isolating read traffic materially protects settlement latency or improves history capacity. MongoDB requires a document-oriented query need or measured advantage for these same access patterns. |
| Kafka sizing and resilience | Estimate event rate as completed and posted workflow transitions per second times the number of published events per transition. Size bytes from encoded event size, retention and replication, then test hot keys, partition throughput, consumer recovery and one-broker failure. For illustration only, 2,000 events/s at 1 KB is roughly 173 GB/day before replication, or about 3.6 TB for seven days at replication factor three before overhead. Agree on workload, latency, availability and recovery targets before sizing. |
| Catch-up and retention | Replay throughput must exceed incoming throughput while serving peak traffic. For example, a 7.2 million event backlog with 2,000 events/s arriving and 3,000 events/s consumed takes about two hours to drain. Retain a recovery margin beyond the largest supported outage or preserve a consistent snapshot and verified catch-up boundary. Test consumer rebalances, broker loss, poison events and rebuild while traffic continues. |

Kafka decouples producers and readers. It does not improve a University queue whose service rate is below arrivals. At a hypothetical 2,000 requests/s in and 1,500/s processed, pending work grows by 30,000 per minute until admission is reduced. Throttle before creating more holds and protect inquiry and callback capacity. PostgreSQL queue claims can use SKIP LOCKED for work distribution. Financial ordering still comes from row locks, constraints and guarded state. [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)

For a public history projection, use a Banking-assigned payer-scoped committed history sequence or an equivalent authoritative coverage mechanism. Advance projected coverage only across a contiguous prefix and keep each posting idempotent. A current-status response or read-your-writes token can carry the required sequence. Serve a projected page only when coverage meets the required boundary, or route the whole page to the primary using the same cursor order. If the contract requires latest committed history across sessions, obtain the required sequence from Banking on each read or use the primary. Measure fallback load under outage and bound it so it does not overwhelm settlement. Preserve the visible success and receipt workflow independently of projector health.


### Candidate coverage mechanism for conditional adoption

Use a transactional per-payer cursor row. Increment it with an UPDATE returning the next value in the same transaction as the posted history and outbox event. A second writer waits on that row, and an aborted posting rolls back the increment. Allocate positions only for posted-history events. A PostgreSQL sequence or maximum observed Kafka offset cannot represent a gap-free committed payer prefix. Keep the per-payer serialization cost in the load benchmark.

The projection commits the idempotent history row and its coverage in one transaction. It advances only through a contiguous set of durably applied positions, including when events arrive out of order. Initialize coverage from a consistent snapshot and replay from a verified boundary. Bind coverage to an active projection generation. On restore or unverified rebuild, disable projected reads until reconciled so a reused cursor value cannot make old coverage appear current. For a page that requires the latest committed state, obtain the payer's required position from Banking and serve the projection only when coverage and the page are read from the same snapshot. Keep the primary path until load and correctness gates pass.

## Decisions and implementation sequence

ADR-0006 revises ADR-0005 and D-03/D-14 settlement semantics while preserving ownership, update D-04 authorization recovery and retain D-09 receipt independence. Amend the SRS, audit findings, architecture, ERD, state and sequence diagrams, both OpenAPI contracts, work leases, tests and milestone plan. ADR-0002 keeps repository/DAO separation and defines the conditions for a dedicated projection.

1. Agree on durable University acceptance, inquiry, callback and closure semantics. Specify Banking posted/reserved accounting, hold transitions, queue limits, reconciliation and state evidence. Review updated contracts before scaffolding.
2. Build the two-service foundation, identity and lookup, then OTP, hold and terminal outcome slices. Enforce Banking and University invariants in local PostgreSQL transactions using pure aggregates, application ports, infrastructure adapters and Zod-validated injected config.
3. Prove same-account and same-obligation races with real overlapping PostgreSQL transactions. Inject crashes before and after every commit, slow University, duplicate and reordered callbacks, permanent unknown results, stale invoice versions, and concurrent capture/release. Verify posted and available balances, journal, PAID and authoritative history. Exercise repeated callback authentication failures and two-sided reconciliation.
4. Benchmark the production workload before launch. Introduce Kafka and a shadow PostgreSQL history projection when replay or read isolation meets the adoption criteria above. Validate replay, freshness and rebuild separately. Pause at the end of each phase for owner review.

There is no deployed schema or data to migrate. This is a phased design replacement. If the University cannot guarantee durable per-operation outcomes and fencing, the hold-first design cannot offer safe automatic release after dispatch. If an SLA requires both finite hold duration and automatic release under an indefinite University partition, the protocol cannot meet it without changing the business risk allocation.
