# Verification and demo plan

Use two independent PostgreSQL databases and real service APIs. Coordinate overlapping connections with barriers and assert committed balances, holds, guards, journal, work and University results. Inject faults before and after every local commit and network acknowledgment. Use Mailpit for email.

| Case | Interleaving or fault | Expected durable result |
|---|---|---|
| TC-CON-01 same account | Reserve 800,000 VND twice against posted 1,000,000 VND for two obligations. | Only one hold. Before capture posted 1,000,000 and available 200,000. After capture both 200,000. Losing claim and work absent. |
| TC-CON-02 same obligation | Two accounts reserve for the same MSSV while University is paused. | One guard and one hold. Losing payer unchanged. After resolution one settlement and one capture. |
| TC-CON-03 University independently | Race distinct operation keys against the same obligation. | One accepted settlement. Each losing key durably rejects or closes. Replay cannot create another settlement. |
| Acceptance wins closure race | Worker takes decision before cutoff under locks, then close arrives and waits. | Close returns ACCEPTED even if the first transaction commits after the cutoff. Banking captures once. |
| Closure wins acceptance race | Close commits CLOSED first at or after cutoff. Resume a delayed worker and a duplicate submit. | Both replay CLOSED. No settlement and no posted debit. |
| Close before submit | Deliver close at deadline, then delayed submit with identical and changed envelopes. | Tombstone fences identical submit. Changed fingerprint conflicts without changing result. |
| Deadline after lock wait | Worker starts before cutoff but waits on the obligation lock until after cutoff. | Trusted clock sampled after locks yields CLOSED. Equality with cutoff also closes. |
| Decision transaction rolls back | Abort an in-flight pre-cutoff acceptance, then run close after cutoff. | No partial PAID or callback. Close commits CLOSED. |
| Outage beyond deadline | Lose University after dispatch and exhaust automatic retries. | Hold and guard remain, status Processing. No posted debit. Re-drive inquiry and closure after restoration. |
| Hold commit crash | Crash before and after guard/hold/work commit, and after dispatch permission before send. | Before commit no hold or work. After commit durable recovery. Permission without known send still requires University evidence before release. |
| University acknowledgment lost | Drop 202 and separately drop terminal callback or close response. | Same-key replay or inquiry returns durable admission/result. Capture or release once. |
| Callback duplication and reordering | Callback beats 202, is delivered twice, and races inquiry and terminal worker. Send invalid credentials and a changed payload. | No state regression. Durable deduplication before acknowledgment. Mismatches quarantined. |
| Worker lease and deadlock | Expire a lease while original worker is live. Force local deadlock. | Same-key replay, stale acknowledgment fenced, whole transaction retry, one financial effect. |
| Stale University lookup | Change invoice eligibility/version after revalidation. | Conditional University decision rejects. Banking releases without a debit or refund journal. |
| OTP and delivery | Force code collision, wrong payer, expiry under lock, attempts exhausted and crash after challenge commit. | Unique active codes, one authorization, expiry at five minutes or sooner, locked state and safe fresh attempt. |
| Posting | Force wrong account, missing leg or unbalanced journal and crash after successful capture. | Invalid journals rejected. A committed capture writes journal, history and receipt together. Release posts no journal. |
| Reconciliation and restore | Restore Banking before an accepted University operation and replay stable export. | Discover mismatch and quarantine or re-drive an evidenced transition. No guessed release. |
| Peak and backpressure | Load representative peak and burst traffic with slow University, repeated callbacks and projection outage if enabled. | New work throttled before excessive holds. Inquiry/close/callback budgets drain existing work. Measure commit p95/p99, backlog age and held value. |

Demo login, MSSV lookup, OTP and customer status. Show available funds during Processing, one posted tuition entry and receipt after SUCCEEDED, and unchanged posted balance after a closed payment. Prove both concurrency cases and durable recovery. If a projection is enabled, test publication lag, duplicates, stale revisions, fallback and snapshot rebuild.
