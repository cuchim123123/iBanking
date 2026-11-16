# Proposal — Distributed tuition settlement

**Status: Proposed.** Scope is a simulated transfer between independently owned services. Production adoption requires participant contracts, recovery objectives, accounting review and operational evidence.

## Recommendation and assumptions

Use separate Banking, Billing and Payment databases with **orchestrated Try–Confirm–Cancel (TCC)**. Payment durably decides commit or abort. Banking and Billing reserve their resources with local ACID transactions and acknowledge finalization after their local commits. Use a durable workflow and transactional outbox for retry and recovery. Compared with a debit-first Saga, this avoids a debit that needs a compensating credit on ordinary pre-commit rejection. Compared with database 2PC, it avoids holding database transactions and locks across network calls. A reservation still ties up business capacity.

This recommendation assumes Banking and Billing can both expose durable, exclusive reservations and guarantee confirmation after a valid commit decision. It also assumes temporary holds and a pending result are acceptable, and that the assignment's consistency boundary is completed payment. If the instructor requires simultaneous visibility across all databases or forbids observable partial posting even while pending, keep the single PostgreSQL boundary for the submission. An external banking partner that offers only debit and status APIs cannot participate in this protocol without a different contract. A real transfer additionally requires a defined clearing account, settlement finality, reconciliation with external statements and an approved reversal policy. For the simulation, Banking posts a balanced VND journal to the payer and a designated tuition clearing account.

## Ownership and comparison

For every split option, Banking owns account balances and the journal. Billing owns canonical invoices and PAID status. Payment owns payer-scoped attempts, OTP, payment idempotency and the customer-facing tuition payment history. Identity, Academic Directory and Notification retain their data. Billing references MSSV and the Gateway composes student identity from Academic Directory. Neither Payment nor the coordinator reads participant tables. Participant operations run against their own database and expose authenticated status and recovery contracts.

| Strategy                    | Transaction and resource states                                                                                                                                                                                                                                                                | Failure handling and operational tradeoff                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orchestrated Saga           | Payment reserves invoice, Banking posts a debit, Billing marks PAID. Workflow runs PENDING → DEBITED → SUCCEEDED, or COMPENSATING → FAILED after confirmed reversal and invoice release. Invoice runs OPEN → RESERVED → PAID or OPEN on release. Banking has no hold in this variant.          | Conditional debit and exclusive invoice claim protect both races. A durable debit can precede PAID. Retry a lost Billing acknowledgment by operation ID. Reverse only after Billing durably rejects and fences any late finalization. A reversal is a separate balanced journal entry and may fail or be forbidden. Recovery is inspectable through Payment, but payer-visible debit/reversal is possible.                                                                                                                                                        |
| Choreographed Saga          | Billing reserves on an authorized event. Banking debits on reservation event. Billing finalizes on debit event. Payment derives PENDING → DEBITED → SUCCEEDED from committed events, or COMPENSATING → FAILED from reversal and release proofs. Same resource states as the orchestrated Saga. | Every local write emits its next event through an outbox. Inbox deduplication, monotonic state transitions and causal identifiers are required. Each context owns its retry and compensation steps. A missing event or cross-topic reorder can strand progress. Avoid competing timeout handlers by assigning one owner to each transition. Distributed reconciliation is harder because the decision is spread across services.                                                                                                                                  |
| TCC                         | Banking holds funds and Billing reserves the invoice, followed by a durable commit or abort decision. See the detailed state machines below.                                                                                                                                                   | Local constraints prevent both races. After commit decision, capture and mark PAID by retrying forward. Holds can remain while a participant or coordinator is unavailable. Payment carries durable recovery state and participants can reconcile by ID.                                                                                                                                                                                                                                                                                                          |
| Database 2PC                | Banking, Billing and any participating Payment financial-result transaction use ACTIVE → PREPARED → COMMITTED or ABORTED. PREPARED resources remain locked. The transaction manager decides after all prepare successfully.                                                                    | Only feasible under common operational control with a compatible transaction manager and participating database endpoints. Prepared transactions can hold locks while the decision is unreachable. Cross-service observers can still see different visibility points while commit messages propagate. Recover from durable coordinator decisions and prepared transaction IDs. Availability and contention costs make this a poor fit across institutions. [PostgreSQL PREPARE TRANSACTION](https://www.postgresql.org/docs/current/sql-prepare-transaction.html) |
| Hybrid with a banking pivot | Billing reserves, Banking holds then captures as the irreversible pivot, Billing finalizes by retry. Payment runs PENDING → HELD → CAPTURED → SUCCEEDED or ABORTING → FAILED before capture. Hold runs HELD → CAPTURED or RELEASED. Invoice runs RESERVED → PAID or OPEN on release.           | Useful where Banking has hold/capture but cannot consume a shared decision. Billing must honor the reservation after capture. If capture outcome is ambiguous, freeze release and resolve using Banking status. Outbox and reconciliation drive progress. Without a contract that guarantees later Billing finalization, a captured debit can remain stranded.                                                                                                                                                                                                    |

The outbox and reconciliation are supporting mechanisms. They deliver work and detect mismatches, while the state machine and database constraints enforce the protocol. Saga pivots and compensations depend on the actual business operations each participant exposes. [Microsoft Saga pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga)

## Alternative sequences

```mermaid
sequenceDiagram
  participant P as Payment
  participant B as Banking
  participant T as Billing
  alt Orchestrated Saga
    P->>T: Reserve invoice
    P->>B: Debit and post journal
    P->>T: Mark paid or return fenced rejection
    opt Definitive fenced rejection
      P->>B: Post compensating credit
      P->>T: Release reservation
    end
  else Choreographed Saga
    P-->>T: PaymentAuthorized
    T-->>B: InvoiceReserved
    B-->>T: DebitPosted
    alt Billing finalizes
      T-->>P: InvoicePaid
    else Billing rejects durably
      T-->>B: FinalizationRejected
      B-->>T: DebitReversed
      T-->>P: ReservationReleased
    end
  else Database 2PC
    P->>B: Prepare Banking transaction
    P->>T: Prepare Billing transaction
    Note over P: Persist global commit or abort decision
    P->>B: Resolve prepared transaction
    P->>T: Resolve prepared transaction
  else Hybrid with Banking pivot
    P->>T: Reserve invoice
    P->>B: Hold then capture funds
    P->>B: Resolve capture status if ambiguous
    P->>T: Finalize after capture or release after confirmed abort
  end
```

## Proposed TCC protocol

```mermaid
sequenceDiagram
  actor U as Payer
  participant P as Payment
  participant T as Billing
  participant B as Banking
  U->>P: Verify OTP with idempotency key
  Note over P: Consume valid OTP and commit workflow and work intent
  P-->>U: Accepted with status URL
  P->>T: Try exclusive invoice reservation
  P->>B: Try funds hold
  alt Both tries confirmed before decision deadline
    Note over P: Commit durable COMMIT decision and work intent
    P->>B: Confirm hold and post balanced journal
    B-->>P: Durable capture reference
    P->>T: Confirm reservation with capture reference
    T-->>P: Durable paid reference
    Note over P: Commit SUCCEEDED and receipt outbox
  else Try rejected or decision deadline passes
    Note over P: Commit durable ABORT decision and work intent
    P->>B: Cancel or record cancellation tombstone
    P->>T: Cancel or record cancellation tombstone
    Note over P: Commit FAILED after both prove cancellation
  end
  U->>P: Read authoritative payment outcome
```

```mermaid
stateDiagram-v2
  [*] --> PENDING_OTP
  PENDING_OTP --> TRYING: authorize once
  PENDING_OTP --> EXPIRED: OTP expires
  TRYING --> COMMITTING: durable commit decision
  TRYING --> ABORTING: durable abort decision
  COMMITTING --> SUCCEEDED: capture and paid proved
  ABORTING --> FAILED: both cancellations proved
```

```mermaid
stateDiagram-v2
  [*] --> NONE
  NONE --> RESERVED: Try wins local predicate
  NONE --> CANCELED: Cancel records tombstone
  RESERVED --> CONFIRMED: matching durable commit decision
  RESERVED --> CANCELED: matching durable abort decision
```

The participant state machine applies to both Banking holds and Billing reservations. CONFIRMED means captured at Banking and PAID at Billing. CANCELED is terminal for that attempt, while the released resource is available to a new attempt. Replays return the recorded result. Rejected Try operations persist their outcomes for replay.

- **Identity and fencing.** Bind each participant operation to a unique payment ID, participant, resource, amount, currency and invoice version. Reject payload changes under the same key. Payment serializes one decision per workflow using a database compare-and-set guarded by a worker epoch. Participant confirmation or cancellation requires authenticated proof of the matching durable decision and reservation token when present. Treat commands from stale workers as replays or reject them if they conflict. Cancellation before Try creates a durable tombstone to prevent a delayed Try from acquiring a resource. Retain tombstones for the full replay horizon and reject expired operation identities thereafter.
- **Expiration.** The deadline limits when Payment may choose COMMIT. Deadline processing races against the commit transition on the same persisted workflow record. Participants do not release on a local timer. They query the authoritative decision or keep the reservation and alert. An expired lease may reassign a worker, but never changes a decision. Resource retention during a partition is the price of safety.
- **Banking.** In one local transaction, conditionally reserve funds only if available balance covers the amount, store the hold and record the operation outcome. Available balance equals posted balance less active holds. Capture removes the hold and posts the balanced journal in one local transaction. A unique payment journal reference prevents duplicate capture. Every competing debit path respects active holds.
- **Billing.** In one local transaction, conditionally reserve the single payable invoice at the agreed amount/version and persist ownership of the reservation. Confirm only that reservation and enforce one winning payment per invoice. Freeze invoice mutation while reserved. Reserve invoice before holding funds, fail fast on contention and use short local transactions. Bound local deadlock retries and rate-limit retries against hot accounts and invoices.
- **OTP.** Payment checks transaction and payer binding, current expiry at most five minutes, global uniqueness among active codes and one-time use. Consume the challenge in the same local transaction that durably starts the workflow. Expiration after authorization does not undo a started workflow. Same-key retries resume or return status without reauthorizing. A terminal rejection requires a fresh attempt and OTP.

## Read semantics and ambiguous outcomes

SUCCEEDED requires durable evidence of Banking capture and Billing PAID for the same payment, invoice and amount, followed by Payment's local commit of success and the receipt outbox. Pending status includes TRYING, COMMITTING and ABORTING. Flag stalled cases for operators without reporting terminal failure. During processing, Banking may show an available-balance hold or a posted debit. Billing exposes the reservation as unavailable for competing payment and may show PAID before Payment commits its result. Banking's statement can show a posted entry before Payment's tuition history includes it. Disclose processing explicitly in the API and UI.

After SUCCEEDED, fresh reads from authoritative service DAOs show committed balance, PAID invoice and successful Payment history. These reads are independent and can include later transactions. Route required reads to authoritative data sources with suitable freshness guarantees. Read the Payment status URL after a timeout, or replay the original idempotency key. A participant timeout is an unknown outcome. Query by operation ID or retry with the same key. A missing result alone cannot authorize release while a delayed request can still arrive.

Banking owns the authoritative account statement and journal. Payment owns successful tuition workflow history with Banking and Billing references. Billing owns the invoice settlement record. Optional MongoDB can serve a rebuildable, Kafka-fed history projection after a separate approval. Public post-payment reads use the authoritative Payment DAO until a freshness and fallback contract is proven.

## Failure matrix and recovery

| Failure                                  | Saga variants                                                       | TCC and pivot hybrid                                                                                         | Database 2PC                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Crash after a local commit or lost reply | Resume durable step or replay outbox event and query outcome.       | Resume recorded decision or verify pivot outcome. Replay participant operations by ID.                       | Recover transaction-manager decision and resolve prepared IDs.                  |
| Duplicate or delayed request             | Inbox/operation deduplication and fenced terminal state.            | Stable IDs, immutable decision and cancellation tombstones.                                                  | Stable transaction IDs and coordinator decision log.                            |
| Debit posted, Billing unavailable        | Keep pending and retry. Reverse only after fenced rejection.        | Keep pending and retry forward after commit or confirmed capture. Keep invoice reservation.                  | Commit decision persists. Resolve unavailable participant on recovery.          |
| Timeout before a decision                | Persist compensation intent where required.                         | TCC may choose ABORT while undecided. Hybrid must resolve ambiguous capture before release.                  | Abort only if the transaction manager can prove no commit decision.             |
| Recovery cannot progress                 | Alert on stranded reservations, missing events or failed reversals. | Alert on aged holds, conflicting proofs or missing participants. Freeze conflicting resources and reconcile. | Alert on aged prepared transactions and restore the authoritative decision log. |

Persist attempt counts, next retry and participant proofs. Use bounded backoff and alert when automatic retries are exhausted. A reconciliation job compares Payment workflow, Banking journal/hold and Billing reservation/paid status using owned interfaces or controlled exports. Re-drive missing steps from durable decisions. Require audited dual control for manual repair. Reconciliation must never invent a commit or abort decision. Production readiness also requires durable replication and backups, tested failover, authenticated service contracts and monitoring of aged holds, pending settlements, journal imbalance and reconciliation breaks.

## Decision and assignment trace

- Supersede **D-03** for ownership and **D-14** for online Billing and Banking dependencies. Preserve one obligation per MSSV and immutable issued amount under **D-01/D-02**. Amend **D-04** and ADR-0003 to consume OTP on durable authorization, then distinguish workflow rejection from an unknown outcome. Retain **D-09**, with receipt outbox committed when Payment records SUCCEEDED.
- **FR-001–007.** Keep login, protected payer profile and terms. Compose MSSV lookup from Academic Directory and Billing, with Banking balance and eligibility validated by participant commands. Support payment for self or another student and use the full invoice amount.
- **FR-008–013.** Email the transaction OTP, validate its binding and lifetime, reserve current funds and debt after authorization, confirm the debit and paid status, then record success and send a durable receipt.
- **FR-014–015.** Run overlapping tests against real participant databases for the same account and same invoice. Assert committed journal entries, holds, invoice owner and Payment history. Include duplicate capture, stale Try after cancellation, deadline races, lost replies and prolonged outage.
- **FR-016–018 and DEL-01–08.** Update editable use case, ownership/ERD and architecture diagrams, version the API for a pending settlement response and polling, seed databases, integrate the web flow and provide repeatable deployment and demo instructions. Demonstrate both races, recovery after partial posting, and matching authoritative reads after completion.
- Keep command handlers, pure aggregates, repository ports and local Units of Work in each context. Query handlers use application read ports and infrastructure DAOs. Remote clients, workflow transport and persistence live in infrastructure. Inject Zod-validated configuration through NestJS DI.

Approval requires accepting visible pending settlement, temporary holds and online participant dependencies, plus confirming both participant contracts can honor a durable commit decision. If approved, revise the ADRs, ERD, state and API contracts before implementation and submit them for design review.
