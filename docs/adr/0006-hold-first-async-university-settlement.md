# ADR-0006 — Hold-first and asynchronous University settlement

**Accepted.** Supersedes the debit-first workflow in ADR-0005. Its Banking and University ownership and one-bank assignment scope carry forward.

Banking commits the funds hold, obligation guard and submission work together. University acknowledges durable admission, then commits one terminal outcome and callback work. Banking captures only on matching ACCEPTED and releases only on matching REJECTED or CLOSED. A proved pre-dispatch cancellation may release locally when no worker ever had permission to send. The public status for any unresolved dispatch is Processing.

Use a bounded acceptance window carried in the immutable operation. University decides against its own trusted clock under the same locks that protect acceptance and closure. An elapsed Banking timer schedules inquiry and closure work. It does not release funds. University unavailability retains the hold and escalates. See the [protocol](../07-data-and-concurrency.md).

The initial dispatch and inquiry work queue is PostgreSQL. Internal Kafka and a dedicated PostgreSQL history projection are the approved scale-out path, gated by production load and recovery evidence. Balance and payment status remain authoritative. A projected history page requires verified coverage or authoritative fallback. See the [scale and recovery analysis](../proposal-hold-first-async-tuition.md).

Phase 5 Banking revalidation uses the canonical obligation ID, including for authorizations created before settlement was deployed. History reads the Banking commit directly and receipts are queued in that commit. See the [implementation checkpoint](../../PROGRESS.md) for the recovery capabilities verified in this phase.

University assigns an export position at the end of each terminal transaction under a bank-scoped transaction lock. The first page fixes a high-water position, and subsequent pages read through that boundary. This serializes only the final publication step per bank. A fresh scan includes results that committed after an earlier scan began. Banking reconciles exported evidence through the same guarded settlement path as callbacks and inquiry. Conflicting evidence is retained for review. An operator with service access can audit and re-drive stalled work without bypassing settlement rules.
