# Pass 1 review · University evidence and fixture administration

Pass 1 implements the owner-approved administrative policy and the evidence boundary in the [architecture remediation roadmap](architecture-remediation-roadmap.md). Payment-platform generalization remains a separate proposal.

See the [change index](pass-1-change-index.md) for the file-by-file inventory.

## Before and after

| Finding                                  | Before                                                                                                                                               | After                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| University terminal evidence             | HTTP reduced responses to a status and code. A bare conflict could become a decline. Callbacks and worker results followed different mutation paths. | The HTTP adapter preserves the full result. `ApplyUniversityOutcomeHandler.execute()` serves submit, inquiry, closure and callback. Payment verifies the bank, payment, fingerprint, immutable request and recorded time. The saga verifies its decision step. PostgreSQL commits the evidence, callback receipt, saga state and next Kafka command together. |
| Duplicate, conflicting or stale evidence | Separate code paths could reach different decisions. Inbox deduplication checked only the event ID.                                                  | Evidence repeats have no second effect. Reusing an event ID for a different payload is a conflict. Worker results carry their original claim token. A lost or expired claim cannot issue a new command.                                                                                                                                                       |
| Legacy settlement paths                  | The general saga also ran its own University decision flow.                                                                                          | The University lane owns remote observation and retry. One handler applies outcomes. Retained historical capture and release steps require bound evidence before dispatch or retry. Unverified work stalls for investigation.                                                                                                                                 |
| Student identity                         | Banking dropped the student ID in the obligation adapter and skipped comparison when missing.                                                        | The adapter retains the University student ID. Payment verifies that both the obligation and student select the same tuition before issuing OTP.                                                                                                                                                                                                              |
| University acceptance time               | A timestamp sampled while loading the operation could survive an obligation lock wait.                                                               | The UoW exposes decision time from a fresh PostgreSQL sample after both locks. The domain owns the terminal transition and enforces the pinned debt, amount, version, eligibility and cutoff. Admission and callback persistence remain atomic.                                                                                                               |
| Destructive administration               | Account cascades could erase holds and operation records. University administration could erase admissions and work.                                 | The commands require nonproduction fixture opt-in and PostgreSQL requires database-level opt-in. Local protections retain reservations, operations, admitted confirmations, work and settled debt. An ordinary capture still posts through the Account use case.                                                                                              |
| Recovery authority                       | Reconciliation could call Account release directly. Durability Lab could overwrite a worker lease and report that work was rescheduled.              | Reconciliation reports observations. Account limits the release RPC to authenticated Payment. Reconciliation and lab redrive requests explicitly report that they were recorded without rescheduling.                                                                                                                                                         |

## Architecture

- **204 → 174 existing violations.** The fitness comparison found 30 resolved entries and zero additions. The scanner and enforcement rules from Pass 0 are unchanged.
- Payment now owns a pure local evidence type and transition. One use case coordinates locked state and dispatches the resulting intent. The HTTP adapter replaces the lossy adapter/translator chain. Existing Kafka consumers and participant transactions remain in place.
- University confirmation uses local contract types and provides hashing and IDs at composition. The application reads time through its decision transaction. Controllers parse request data and dispatch.
- Account fixture commands have paired input and handler files. Listing customers uses a dedicated query handler over a read port. The migration enforces restrictive financial references. The ERD parser now tracks unique and foreign-key drops by constraint identity.

## Verification

| Check                                         | Result                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace lint and typecheck                  | Passed. The Pass 0 suite also has a separate strict typecheck.                                                                                                                                                                                                                           |
| Unit, simulated fault and architecture suites | 524 passed in 142 test files. This includes delayed callback, closure conflict, missing student identity, gRPC forward recovery and orphan audit coverage.                                                                                                                               |
| Isolated PostgreSQL and MongoDB suite         | Eight checks passed in the combined run. Focused follow-up checks also passed with a restricted database role, admission versus fixture-delete contention, settled PAID immutability, and normal reserve/capture.                                                                        |
| Phase 3 PostgreSQL integration                | Three passed in an isolated database. Repeated bad evidence created no inbox row. Concurrent valid callbacks produced one applied outcome, one replay, and one capture intent.                                                                                                           |
| Real database fault injection                 | A failed University settlement write retained QUEUED and OPEN state, then retried successfully. A failed Payment outbox insert rolled back evidence, saga transition and inbox receipt, then retried exactly once. The deadline race committed CLOSED after the PostgreSQL lock barrier. |
| Diagram validation                            | Passed. Three existing canvas-size warnings remain.                                                                                                                                                                                                                                      |
| Full Compose callback and process fault suite | The isolated stack built and reached healthy status. Docker Desktop then returned engine HTTP 500 errors during seed. Scope-limited shutdown failed and Desktop restart timed out. Full fault-suite and browser results remain pending. The isolated project is `ibanking-pass1-review`. |

The former Pass 0 tests for unbound closure, late acceptance and cascading deletion now assert the required safe behavior. The incomplete ledger reply and stale history tests document remaining defects.

## Verification follow-up

The Pass 1 commit `e986f98` was pushed separately. With the updated browser fixture, all three end-to-end scenarios passed on images built from that commit. The fault suite passed the first three scenarios. The fourth scenario lost its database connection when several isolated containers exited together. The failure interrupted the assertion, and the container records had no OOM kill flag. Both scoped Compose projects have no running or stopped containers. Their named volumes were retained.

### December 17 retest

The exact Pass 1 runtime images passed all four University fault scenarios with direct reads in the Payment, Account, Ledger and University databases. The final closure case kept the hold across the cutoff, applied the durable closure, released once and rejected contradictory late acceptance. The Chromium test completed sign-in, OTP, tuition payment, balance refresh and transaction history. The three HTTP and SSE scenarios had passed on the same runtime images during the earlier retest.

## Local performance

The Pass 0 PostgreSQL status read workload was rerun at the same fixture sizes and concurrency. The status DAO is unchanged.

| Concurrency | Pass 0 reads/s | Pass 1 reads/s |   Pass 0 p95 |   Pass 1 p95 |
| ----------: | -------------: | -------------: | -----------: | -----------: |
|           1 |        509–693 |        617–691 | 1.89–2.63 ms | 1.99–2.79 ms |
|           8 |    3,154–4,468 |    3,597–4,370 | 2.17–3.92 ms | 2.47–2.96 ms |

These samples do not show a consistent status-read regression. The confirmation decision adds a database clock round trip under lock, and evidence application now locks both Payment and saga together. The settlement path has no paired throughput baseline yet.

## Outstanding risks and decisions

- Before deploying over old in-flight work, identify legacy rows with unbound capture or release evidence. The new version stalls those paths rather than making an unproven effect. The operator procedure is in the [runbook](13-operations-runbook.md).
- Fixture opt-in belongs to a disposable, quiesced deployment. A local database can protect its own durable admissions and financial records. It cannot prove the absence of pre-admission work in another service.
- The existing shared internal credential still limits identity assurance between service peers. This pass narrows release calls and fails closed when their credential is missing. Production credential changes remain separate.
- Ledger and other participant reply proof, broader lease recovery, redrive execution, reconciliation cursor repair and stale history routing remain in their scheduled passes. The ledger and history characterization tests still expose those defects.
- The owner conditionally approved Pass 1 and approved the narrow PostgreSQL transaction and Expand–Contract policies for Pass 2.
