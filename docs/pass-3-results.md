# Architecture remediation Pass 3

## Recovery and redrive

University’s export can now resume from a completed snapshot. Existing clients can keep reading bounded pages using `nextCursor`. The scheduled worker uses a bank-scoped checkpoint and resumes after the last committed page. A PostgreSQL compare-and-set prevents a competing worker from overwriting progress. The checkpoint, audit page, and quarantine and discrepancy writes commit together. A concurrent worker can still repeat a Payment request before learning that it lost the checkpoint race. Payment treats matching evidence as a replay.

Payment independently inquires with University and compares the bank, payment, fingerprint, outcome, decision time and settlement ID or reason. It applies matching evidence through the existing saga transaction. The operator command respects active worker leases. An admin-only scan can report discrepancies. Executing manual Payment recovery requires the additional operator credential and an idempotent audit request. An unavailable University leaves the payment unresolved and its hold in place.

The scan checks available Account and Ledger evidence for already completed payments. Payment owns and verifies the financial transitions initiated by recovery. The separate accounting lag and orphan hold audit commands remain available for incident investigation. Operator redrive is scoped to University outcome recovery in Payment.

## Delivery and retention

Notification claims a logical email job in PostgreSQL, performs SMTP I/O outside the transaction, and accepts completion only from the current generation before its lease expires. A successful delivery, skip, or failure updates the delivery through the domain model. A failure writes its retry or DLQ continuation in the same transaction as the delivery result. The Kafka consumer acknowledges after that commit. OTP projection ordering uses the logical delivery attempt so repeated lease takeovers cannot move a message into a new challenge generation. Existing v1 messages and persisted delivery rows remain readable.

The ordinary age cutoff preserves Notification retry and DLQ continuations. These records can grow and retain recipient data for retries. Approve cleanup using real connector checkpoints, broker retention, access controls and replay requirements. SMTP can physically deliver twice when the server accepts a message and its acknowledgement is lost.

## Verification

| Check                            | Evidence                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture fitness             | 141 to 126 violations. Fifteen retired entries, zero additions, unchanged checker.                                                                                                                                                                              |
| Workspace gates                  | Lint, workspace and Pass 0 typechecks, and all 559 unit tests across 143 suites passed. The admin UI test that timed out during the concurrent Docker build passed after the fixture stopped, with its original assertions and timeout.                         |
| PostgreSQL and Redis integration | 14 passed across three suites. Tested checkpoint rollback, competing writers, redrive replay and live lease handling, and durable retry and DLQ rows after stale completion. The SMTP ambiguity test used a controlled sender at the I/O boundary.              |
| Live University faults           | Five passed. The new redrive case checks legacy and incremental export, authorization, an interrupted closure callback, audit-only access, idempotent replay and HTTP 409 on conflicting replay. Payment, Account, Ledger and University were checked directly. |
| Browser, HTTP and SSE            | Four passed against the final Notification image, including successful and rejected payments and a Chromium payment with emailed OTP and posted history.                                                                                                        |
| Live Compose integration         | Thirteen passed, including Kafka buffering during an Account outage, Ledger outage recovery, interrupted orchestrator recovery, overspending and duplicate-tuition concurrency, and CDC restart.                                                                |
| Diagrams and contracts           | Diagram validation passed with three existing canvas warnings. The University OpenAPI document parsed successfully.                                                                                                                                             |

The first live redrive attempt found a protobuf empty-string default reaching the optional export validator and returning HTTP 500. The corrected parser passed the controller regression and all five live fault scenarios.

## Rollout measurements

The scheduled scan currently reads one page per cycle, with up to 100 records per page and eight concurrent evaluations. With the default ten-second interval, that is at most ten records per second before retries or slow owner inquiries. Measure the initial scan, steady-state terminal volume, owner RPC and database waits, hold age, notification retry lag, and continuation storage under matched load before setting production limits. The existing status DAO microbenchmark covers a separate read path.

The local PostgreSQL status read benchmark completed after a disposable-container startup timeout on the first attempt. Three samples at each concurrency used the established 4,096-payment dataset and 1,024 reads per sample.

| Concurrent readers |     Reads/s |          p95 |          p99 |
| -----------------: | ----------: | -----------: | -----------: |
|                  1 |     338–386 | 3.63–4.19 ms | 4.33–6.77 ms |
|                  8 | 2,108–2,537 | 4.06–6.72 ms | 4.99–8.22 ms |

The single-reader samples and warmed eight-reader samples were slower than the earlier Pass 2 measurements. This DAO was unchanged in Pass 3, and the measurements were taken on separate runs. Use a paired run to isolate the difference. Recovery throughput and notification lag remain separate performance gates.

See the [runbook](13-operations-runbook.md) for credentials and deployment order and the [file inventory](pass-3-change-index.md) for the complete review scope.
