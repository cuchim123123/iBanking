# Proposal — External iBanking integration with University Tuition

**Historical proposal.** The accepted one-bank scope and implementation design are in [ADR-0005](adr/0005-external-banking-tuition-settlement.md). The assignment transcription requires full tuition payment, both concurrency guarantees and consistency after completion. It does not specify ownership or a university protocol. This proposal applies the clarified external-bank context.

## Ownership and recommendation

| Boundary            | Owns                                                                                                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Banking             | Customer authentication and account profile, accounts and balances, OTP, payment attempts, idempotency, balanced journal, customer history and workflow outbox. The coordinator and workers belong to Banking. |
| University Tuition  | Student records, MSSV lookup, canonical invoice identity, amount/version, settlement acceptance and PAID status. The University Tuition API is the integration endpoint.                                       |
| Supporting adapters | The web app calls Banking. Banking uses an email provider for OTP and receipts. A separate Identity or Notification service requires a separate operational reason.                                            |

Deploy Banking and University Tuition independently with separately owned PostgreSQL databases and authenticated HTTPS APIs. Banking stores an invoice reference and the amount/version authorized by the payer as a snapshot. University Tuition remains the authority for the current obligation. The earlier Financial Core co-owned canonical tuition and funds. The subsequent three-context TCC proposal assumed an independent Payment database and University reservation support. Both assumptions are superseded in this proposal.

Use **durable Banking orchestration with local debit, idempotent University confirmation, forward recovery, and reversal after definitive rejection**. This is a narrow orchestrated Saga. A Banking-only uniqueness guard suppresses competing debits for an obligation inside this bank. University enforces one acceptance across channels. The guard gives Banking no authority over University state.

| Strategy                                                         | Assessment                                                                                                                                                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forward recovery alone                                           | Handles lost replies and temporary outages. Cannot settle an obligation another channel already paid.                                                                                        |
| Forward recovery with fenced rejection and compensating reversal | Recommended. Uses lookup, confirmation and inquiry on the University side. A local Banking reversal is recoverable and auditable. It requires explicit approval of temporary pending debits. |
| University reservation or TCC                                    | Could prevent cross-channel payment races before debit, with added hold, expiry, fencing and recovery contracts. University support is unverified.                                           |
| 2PC                                                              | Requires coordinated database participation and recovery across organizations. Outside the proposed API relationship.                                                                        |
| Reconciliation alone                                             | Finds discrepancies. It cannot prevent duplicate acceptance or close unknown outcomes without authoritative operation results.                                                               |

```mermaid
flowchart LR
  W[Web app] -->|HTTPS| B[Banking API and workflow]
  B --> BP[(Banking PostgreSQL)]
  B -->|Lookup, confirmation, inquiry| U[University Tuition API]
  U --> UP[(University PostgreSQL)]
  B -->|OTP and success receipt| M[Email provider]
```

## Flow and transaction boundaries

```mermaid
sequenceDiagram
  actor P as Payer
  participant B as Banking
  participant D as Banking PostgreSQL
  participant U as University Tuition
  P->>B: Look up MSSV and initiate full payment
  B->>U: Get canonical obligation
  B->>D: Persist attempt and bound OTP verifier
  B-->>P: Send OTP via email provider
  P->>B: Verify OTP with idempotency key
  B->>D: Validate and consume OTP, persist PROCESSING and work intent
  B-->>P: 202 and payment status URL
  B->>U: Revalidate current obligation and agreed amount
  B->>D: Claim local invoice guard, debit, journal and enqueue confirmation atomically
  B->>U: Confirm with stable bank payment ID
  alt Matching durable acceptance
    B->>D: Commit SUCCEEDED and receipt intent
  else Response unknown
    B->>U: Inquire or retry same confirmation
  else Durable rejection fences future acceptance
    B->>D: Commit REFUND_PENDING and reversal intent
    B->>D: Post linked credit, commit REVERSED and release guard
  end
  P->>B: Poll status and read Banking history
```

1. Banking uses authenticated payer identity and the University lookup to create an attempt and email a transaction-bound OTP. Enforce global active-code uniqueness within Banking, protected verifier storage, expiry at or before five minutes, and one successful verification. In a local transaction, consume the valid challenge and persist the authorized attempt, operation result and revalidation work. Same-key replay returns the same attempt and status URL. A new verification key cannot reuse the challenge.
2. Banking revalidates after OTP using the authoritative API. If invoice ID, version or amount no longer matches, stop before debit on a definitive mismatch. An unavailable API leaves the attempt processing until a proposed authorization deadline, which may fail the attempt only if no debit has committed. Serialize that transition against debit. The lookup is advisory across the network interval. University rechecks eligibility atomically on confirmation.
3. Banking acquires its obligation guard, conditionally debits the account, posts the balanced journal entry to a designated tuition clearing account and records PENDING_CONFIRMATION plus outbox in one local transaction. Release an uncommitted claim on rollback. Guard ownership lasts until the durable outcome, with successful claims retained for the obligation's lifetime. This forbids simultaneous un-reversed debits for the same obligation within this bank. A later attempt may proceed only after an earlier rejected debit is reversed. The clearing account is a simulation assumption. A real partner contract must define clearing and remittance separately.
4. University accepts only one payment. Banking retries forward while the outcome is unknown. Only a durable, operation-specific rejection that precludes later acceptance authorizes a full linked reversal. Refund timing and escalation are business decisions. A paid lookup, a missing inquiry result, timeout, generic 4xx, or retry exhaustion alone cannot authorize reversal.
5. Banking posts a matching reversal using an immutable opposite journal entry and restores the payer balance in one local transaction. It updates the attempt and releases the guard in that same transaction. No OTP is needed for system compensation. The reversal policy must guarantee that the original payer can be credited even if the account becomes restricted, or define an audited exception path.

## Proposed Banking–University API

| Endpoint                                                     | Request and result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /v1/students/{mssv}/tuition                              | 200 with student display name, obligation ID, amount in exact VND decimal string, version and OPEN/PAID state. 404 for unknown student or absent obligation with distinct codes.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| PUT /v1/banks/{bankId}/tuition-confirmations/{bankPaymentId} | Body includes obligation ID, expected version and full amount, currency and opaque bank journal reference. Bank identity is bound to service credentials. 201 on first acceptance and 200 on accepted replay with stable settlement ID, operation ID, obligation, amount and acceptance time. A durable business rejection returns 409 with stable operation result such as ALREADY_PAID or OBLIGATION_CHANGED. A changed fingerprint returns a separate conflict requiring investigation. Malformed or unauthorized requests return validation/authentication errors. 503 or timeout leaves Banking to resolve the outcome. |
| GET /v1/banks/{bankId}/tuition-confirmations/{bankPaymentId} | 200 with ACCEPTED or REJECTED and matching immutable result. 404 means no result visible and permits same-key replay. It does not prove a delayed request cannot arrive.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

University keys operation records by authenticated bank and bank payment ID. Serialize same-key operations with a database uniqueness constraint, compare fingerprints, and commit the outcome together with any invoice mutation. A business rejection for a valid operation is terminal for that key even if the obligation changes later. Retain results and settlement references across the replay and reconciliation horizon. Use authoritative reads for inquiry. Expose a bank-scoped paginated settlement export or reconciliation API for finding University-side records absent from Banking's work queue. Keep PII out of confirmation payloads.

## Customer state and history

| State                | Meaning and visibility                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PENDING_OTP          | OTP challenge issued. No debit.                                                                                                                                                     |
| PROCESSING           | OTP authorized and revalidation/debit work queued. Show processing.                                                                                                                 |
| PENDING_CONFIRMATION | Debit and journal committed. Show pending tuition confirmation and the actual reduced Banking balance. University may already show PAID if Banking has not recorded the result.     |
| SUCCEEDED            | Banking recorded matching durable University acceptance and committed successful history and receipt intent. Fresh authoritative reads show the debit, paid obligation and success. |
| FAILED               | Definitive pre-debit rejection or an approved pre-debit deadline that atomically closed the workflow. No debit.                                                                     |
| REFUND_PENDING       | University durably rejected this operation. Debit is visible while the credit is pending. Escalation preserves this state until resolution.                                         |
| REVERSED             | Full compensating credit committed. Show both journal effects linked to the attempt, with a net zero effect from this payment.                                                      |

Payment history is a payer-scoped Banking DAO over committed payment state and journal records. Show pending and failed attempts with their status and preserve posted debit and reversal entries in the statement. After ambiguous client response, poll Banking status or retry verification with the original key. Banking sends the receipt from its outbox only after SUCCEEDED. An email outage affects delivery independently.

## Concurrency, failure and reconciliation

| Scenario                                                                | Control and acceptance test against real PostgreSQL                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same account, different debts                                           | Race conditional balance updates in separate connections. Assert no overdraft and only the funded debit and journal commit.                                                                                                                                                                                                                                                        |
| Two bank accounts, same MSSV                                            | Race after both OTPs are valid. Use canonical obligation ID in the Banking guard. Assert a single pending or successful debit and one University acceptance, even across multiple Banking instances.                                                                                                                                                                               |
| Two debits reach University from independent channels or a guard breach | Race University confirmation with distinct keys. Conditional OPEN → PAID and a unique settlement per obligation leave exactly one winner. The losing bank reverses only on its durable rejection. Test the reversal delay and unchanged winner. A same-bank duplicate debit is a defect to reconcile. Cross-channel temporary debits are possible because the bank guard is local. |
| Crash after Banking debit before API call                               | Kill worker after commit. Restart and drain outbox. Verify one journal debit and a resolved outcome.                                                                                                                                                                                                                                                                               |
| University commits PAID and response is lost                            | Drop the response after commit. Inquiry or same-key replay returns the same receipt. Assert no reversal.                                                                                                                                                                                                                                                                           |
| Duplicate API calls and repeated OTP                                    | Run parallel duplicate verification and confirmation, including altered payloads. Assert stable outcome for matching keys, conflict for altered input and a single debit, acceptance and receipt intent.                                                                                                                                                                           |
| Banking or University unavailable                                       | Simulate outage before debit and after debit. Before debit show processing or definitive pre-debit failure. After debit keep pending and retry/inquire. Verify restart recovers durable work.                                                                                                                                                                                      |
| Refund delayed or fails                                                 | Leave REFUND_PENDING visible. Retry with unique reversal identity. Inject credit transaction rollback and lost acknowledgment. Assert one final credit and intact original journal.                                                                                                                                                                                                |
| Coordinator or reconciliation worker crashes                            | Use durable work records, lease expiry and guarded monotonic state updates. Crash between reading remote status and local commit and around reversal commit. Re-run the scan and assert no duplicate effect or contradictory terminal state.                                                                                                                                       |

Banking schema requires a nonnegative balance constraint, one live or successful guard per obligation, one debit and at most one linked full reversal per attempt, unique payer/operation/idempotency keys, globally unique active OTP fingerprints, and unique outbox intent per payment and operation. Keep balance, journal and outbox updates under one Unit of Work. University requires a unique bank operation key, a unique settlement per obligation and an atomic conditional acceptance against current OPEN state, version and full amount. Row predicates and uniqueness must hold under contention. [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)

Banking reconciles aged pending debits by querying University operation results and comparing authenticated settlement exports against Banking payments, journal and reversal records. Repair by re-driving recorded work. A University acceptance with no matching debit, acceptance after reversal, mismatched amount or inconsistent terminal evidence goes to an audited exception queue. Persist retry schedules, progress and outcomes. Use bounded automatic retries and alerts for aged pending confirmation, reversal backlog and unmatched settlements. Operators may re-drive a proven action under audit. An unknown result remains pending until authoritative evidence resolves it. [Compensating transaction recovery](https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction)

## Engineering and assignment traceability

- FR-001–007 cover Banking login, read-only payer details, balance and terms, University MSSV lookup and whole-obligation payment for self or another student.
- FR-008–011 cover emailed OTP, binding, global active uniqueness, maximum lifetime, one successful use and revalidation after OTP.
- FR-012–015 cover debit, University PAID, successful history, receipt and both real database races. This design assumes the final-outcome consistency requirement allows visible intermediate debits with durable recovery. If the grading rule prohibits an observable pending debit, this flow needs a different University contract.
- FR-016–018 and DEL-01–08 require revised Use Case, ERD, architecture and OpenAPI, two persistent independently running APIs, the integrated UI, fixtures and repeatable deployment/demo. Demonstrate both races, post-completion reads and crash recovery.
- Keep TypeScript/NestJS, pure aggregates, command repositories and local Units of Work, application query ports and infrastructure DAOs, thin controllers and Zod-validated injected configuration. University integration, email and outbox workers are adapters. Each system reads its own database.
- Kafka may support separately justified event consumers. Durable PostgreSQL work records and HTTP suffice here. MongoDB could support an optional rebuildable history projection after a freshness design and measured need. Redis may cache display-only data with TTL and fallback after measurement. Use authoritative sources for all eligibility, money, OTP and completion decisions.

Approval would supersede D-03 and D-14 in ADR-0001, amend D-04 and ADR-0003 for durable OTP authorization, and adapt ADR-0004 to the Banking success commit. D-01/D-02 remain subject to the University obligation contract. Review the SRS, register, context model, diagrams and ERD, OpenAPI, persistence, OTP, test plan, implementation sequence and rubric evidence together before scaffolding. Confirm University can provide terminal operation outcomes and that temporary debits and full system reversals are acceptable. Set the pre-debit authorization deadline and the pending-confirmation and reversal escalation policy before enabling the flow.
