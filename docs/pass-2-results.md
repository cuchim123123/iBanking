# Pass 2 review · Participant evidence and saga ownership

See the [change index](pass-2-change-index.md) for every file in this pass and the [wire compatibility plan](pass-2-wire-compatibility.md) for deployment and replay gates.

## Before and after

| Finding                              | Before                                                                                                                                       | Pass 2                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment reply correlation            | A reply could advance a loosely matched saga. An incomplete Ledger success could substitute the payment ID for the journal ID.               | Wire decoding and routing validate kind, step, status, IDs and the Kafka key. Payment requires the expected active command under lock and verifies the owner’s durable result. Completion requires a captured Account reservation, the real journal ID and an exact two-leg Ledger posting.                                                       |
| Release and forward recovery         | Historical branches inferred effects from intermediate state or RPC responses. Error recovery could adopt a replacement worker’s claim.      | Bound University acceptance permits capture and forward Ledger recovery. Only bound rejection permits compensation. Historical Ledger retries and finalization require the Account capture. Finalization also reads the journal owner. Timeouts leave the financial outcome unresolved. Recovery persists against the original token and version. |
| Account and Ledger command execution | Transport DTOs reached into application handlers. Multi-entry handlers took broad transaction handles, and replay validation was incomplete. | Paired commands have one execute entry point. Work runs over scoped repository ports in one owner-local transaction. Domain methods verify immutable reservation terms and exact ledger entries. Inbox, mutation and reply outbox commit together.                                                                                                |
| Duplicate and conflicting delivery   | Cached replies primarily matched an ID and could be reused with different semantics.                                                         | Participant inboxes bind operation, payload and routing semantics to the command. Exact replays preserve the stored outcome. Conflicts go to quarantine or the existing durable Kafka DLQ without advancing financial state.                                                                                                                      |

## Architecture

- Application commands own transactional orchestration and aggregate invocation. Kafka and gRPC mapping live at their boundaries. Passed-through PostgreSQL handles are confined to adapters for the new use cases.
- Payment reply processing verifies owner evidence before acquiring local locks, then rechecks the command under lock. The same local transaction writes the inbox, Payment and saga state, any obligation-guard change and the next outbox record.
- Ledger completion and its captured and receipt events use one application operation in both current Kafka and historical recovery paths. Successful payments retain the obligation guard.
- Fitness violations fell from 174 to 141, with 33 removed and zero added entries. The scanner and its rules are unchanged.

## Verification

- All 555 unit and simulated failure tests passed across 142 suites. Workspace lint, workspace and Pass 0 typechecks, Prisma schema validation, and diagram validation passed. Three existing diagram canvas warnings remain.
- All 12 checks passed against isolated PostgreSQL and MongoDB. The tests cover Account and Ledger rollback after reply writes, concurrent replay, preservation of the legacy digests, CQRS owner reads, and Payment quarantine, rollback and exactly one captured and receipt event after retry.
- The Pass 1 images passed all three HTTP and SSE scenarios with the corrected test fixture. Three of four full-stack fault scenarios passed. The fourth lost its database connection during a Docker engine outage before it could verify retention of an expired hold and subsequent closure. Both isolated Pass 1 projects were stopped and their volumes retained.

## Verification added on 2026-12-07

- The Chromium test exercises the actual Banking UI from sign-in through emailed OTP, tuition and payment status, posted balance and history. The installed browser launched successfully. The workflow awaits the isolated stack.
- The fault and Compose suites read the authoritative databases at recovery checkpoints. They compare the captured or released reservation, wallet totals, exact Ledger entries, University operation, guard and single business effects. The closure case replays the durable result and verifies rejection of contradictory evidence.
- All 30 PostgreSQL and Redis tests across seven existing suites passed. All 13 tests in the isolated PostgreSQL and MongoDB suite passed. They exercise real owner evidence, conflicting legacy and identity-bound cached replies, interrupted writes and stale-worker takeover. Targeted lint, type checks for all seven integration suites, and all 86 focused contract, replay and architecture tests passed.

## December 17 live verification

- The exact Pass 1 runtime passed the Chromium payment workflow and all four University fault cases with authoritative database assertions. Its three HTTP and SSE cases passed in the earlier run.
- A live mixed-version rollout upgraded Account and Ledger in the Pass 1 fixture. Payment still used the exact Pass 1 image. Chromium completed settlement and the database checks found a single capture, a balanced journal and the correct tuition status. The isolated PostgreSQL tests separately exercised old and upgraded inbox rows, strict command IDs and conflicting replies.
- Checked the application, package and runtime inputs before reusing the 13 Pass 2 images for the current candidate. Pass 2 passed all four University fault scenarios, all four end-to-end scenarios, and all 13 Compose integration checks. These include independent participant outages, Payment process termination and recovery, concurrent balance and obligation contention, duplicate callbacks, Redis restart and OTP reissue, and CDC restart and recovery.

## Local Docker recovery

The Docker Linux VM showed 32 MiB available memory and 79% full memory pressure during the stalled parallel build. The regular engine socket returned HTTP 500 and WSL probes timed out. The alternative Docker socket later recovered. All 13 Pass 2 images then built serially. Startup then stalled during database and Debezium readiness. Four bounded probes failed to recover the engine. The Pass 2 browser and full-stack fault cases remain pending. The startup client was canceled and the scoped test containers and volumes were preserved. The owner approved a normal restart after a workload inventory. A fresh inventory identified all 16 active tasks as the isolated Pass 2 fixture. The stop request timed out, then Desktop shut down gracefully. One normal startup recovered the Linux engine. The integration fixtures ran in isolation and the temporary PostgreSQL and Redis project was removed after its tests. A distinct default Docker subnet-pool exhaustion blocked the first Pass 1 startup. Checked fixture-only subnets resolved it. A later startup stalled after Debezium Connect, with about 47 MiB of available VM memory and zero free space in the 2 GiB swap. The isolated startup process was canceled and the fixture data was preserved. After checking all 11 active task identities, a second normal recovery retried with fixture-only 256 MiB Kafka and Debezium heap caps and CDC-last startup. Available memory dropped to 78,352 KiB with no free swap before CDC and Banking Web started. The runner canceled startup before adding another JVM. Docker returned HTTP 500 to the ownership check for a scoped stop, leaving the partial fixture preserved for recovery. On December 17 a normal start from a stopped WSL state provided about 6.7 GiB of available VM memory and unused swap. The isolated fixtures completed their staged startup and all live checks with the same reduced Java heap profile. The scoped fixtures preserve named volumes for follow-up.

## Local performance

The status DAO benchmark kept the Pass 0 workload of 4,096 seeded payments, 1,024 reads per sample, and three samples at each concurrency. The benchmark ran on the existing status DAO.

| Concurrent readers | Pass 1 reads/s | Pass 2 reads/s |   Pass 1 p95 |   Pass 2 p95 |   Pass 2 p99 |
| -----------------: | -------------: | -------------: | -----------: | -----------: | -----------: |
|                  1 |        617–691 |        544–649 | 1.99–2.79 ms | 2.21–2.58 ms | 2.87–3.10 ms |
|                  8 |    3,597–4,370 |    2,341–4,321 | 2.47–2.96 ms | 2.38–7.15 ms | 3.13–9.66 ms |

The first eight-reader sample fell to 2,341 reads/s with 7.15 ms p95. The next two returned 4,132 and 4,321 reads/s. Two December 7 runs also showed a slower first eight-reader sample at 1,884–2,035 reads/s and 9.07–11.41 ms p95. Their later samples ran at 3,961–4,524 reads/s and 2.15–2.76 ms p95. The first-sample slowdown warrants controlled warm-up and profiling. These measurements cover local status reads. Settlement needs a matched load for throughput, end-to-end p95 and p99, owner-inquiry latency, database lock and pool waits, event lag and hold age. Repeat the read benchmark under controlled cold and warm conditions to isolate the first-sample slowdown.

## Rollout and open work

- Deploy Account’s additive inquiry response before upgrading Payment. Keep legacy emitters active. Inventory actual topic retention, offsets, CDC and outbox backlog, cached replies, persisted sagas and supported archive replay before contracting the protocol.
- A success reply normally costs one owner inquiry before Payment opens its transaction. Ledger completion reads Account and Ledger in parallel. An owner outage delays progress, including stale replies that reach the inquiry before the lock check. Observe lag and owner load during rollout. The local status-read benchmark measures the existing DAO separately from settlement throughput.
- Historical steps stay replayable while live state is inventoried. The direct gRPC fallback remains available to existing isolated harnesses. Production composes the Kafka dispatcher. Reconciliation scan, redrive and notification recovery remain in Pass 3.
