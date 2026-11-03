# Phase 0 decision review

All six decisions below await approval. The recommendations follow the assignment transcription and the rubric traceability notes. The original screenshots and rubric PDF are absent from the repository, so their contents still need direct verification when available.

| ID | Recommended policy | Tradeoff and design impact |
|---|---|---|
| D-01 | Seed one canonical full tuition debt per MSSV for the demo. | Lookup and the one-payment invariant stay simple. Term-based billing would require a defined obligation identity and a rule for aggregating outstanding fees into a full payment. |
| D-02 | Freeze the amount on issuance and exclude adjustments from the demo. | The invoice and OTP-backed payment retain a stable amount. Future adjustments need an explicit replacement and stale-attempt policy. |
| D-03 | Payment Service owns invoices and PAID state, wallets, payment history and ledger in one PostgreSQL database. Academic Directory owns MSSV and student identity. | The two required races can be enforced within one ACID transaction. The Payment Service owns both wallet and tuition settlement responsibilities. |
| D-14 | Finalize against the Payment Service's canonical invoice without a live campus tuition dependency. | Settlement can proceed when a directory is unavailable. A future campus integration needs an invoice provisioning and reconciliation policy. |
| D-04 | After correct OTP verification, a definitive business rejection makes the attempt FAILED and revokes its challenge. A fresh attempt requires a new OTP. | A payer must restart after a stale balance or already-paid invoice. Transient database failures need bounded retries and ambiguous outcomes need status lookup or same-key replay. The failed attempt and revocation must be coordinated so a concurrent request cannot settle it between rollback and failure recording. |
| D-09 | Preserve SUCCEEDED after financial commit and persist a receipt intent for bounded, independent delivery retries. | Receipt delivery can lag and SMTP can deliver duplicates after an ambiguous acknowledgment. A transactional outbox preserves the receipt intent across crashes. Broker selection is deferred. |

## Review checkpoints

- Keep payer identity tied to authentication and the full amount tied to the canonical invoice.
- Prove same-wallet overspending prevention and same-invoice double-payment prevention with overlapping transactions against real PostgreSQL and assertions against committed records.
- Prove transaction-bound OTP uniqueness among active challenges, expiry at five minutes or sooner, and one successful use.
- After approval, record the decisions in the ADRs and produce editable Use Case, ERD, architecture, context map, payment and OTP state, sequence diagrams and the first OpenAPI contract. Validate source syntax and review data ownership, routes and errors against the SRS before scaffolding.
