# Pass 7 release verification

## Scope

This review covers the shipped local Compose profile and a rehearsal from the previous approved commit. The reference is Pass 5 `162935bbda1c99179ee8167e0ae7fb2a290dec69`. The release candidate runtime is Pass 6 `5d3e8ffa3f0b8b52c9d2cdb3284964df075f398d`. Pass 7 adds verification tooling and updates documentation and diagrams. The existing PostgreSQL owners, worker protocol, service boundaries and production HA scope still apply.

The architecture ledger contains 65 open entries. The [architecture review](pass-7-architecture-review.md) identifies the responsible bounded context and completion evidence for every entry.

## Fresh deployment evidence

- Fresh PostgreSQL started with the exact repository migrations applied for all eight data owners. Cluster identifiers confirmed separate Banking, Tuition and Student servers. Banking service roles had owner-only access among the six Banking databases and lacked cluster-admin privileges.
- The local route check verified customer, admin and partner network boundaries. All four release-readiness checks passed after correcting the documented OTP reissue and timeline schemas. The generated architecture preview now matches the running University console, payment routes and partner bearer authentication.
- Four live University and Student tests, five Banking end-to-end tests, five University fault drills and 13 Compose integration checks passed on the candidate. Those suites exercised both browsers, concurrent payments, crash recovery, lost callbacks, hold retention after the cutoff, operator redrive, Redis recovery and Debezium replay.
- The local University databases use anonymous volumes and bootstrap superuser roles. The documented upgrade keeps the data mounts attached. Managed persistent storage, backup/restore proof and least-privilege runtime credentials remain gates for an external deployment. See the [persistence review](pass-7-architecture-review.md#deployment-and-operational-boundaries) and [Docker Compose volume behavior](https://docs.docker.com/reference/cli/docker/compose/down/).

## Upgrade rehearsal

Student Management was upgraded first. The old Tuition service reconciled all 436 Student records through the legacy list. The upgraded Student service also returned a page and cursor to the new request shape. Then the candidate services started with the same Banking, Tuition, Student, MongoDB and Kafka data mounts. All five CDC tasks returned to running state.

The pre-upgrade payment remained successful. Owner-store checks confirmed its captured reservation, balanced journal, exclusive obligation guard, Payment outbox events, PAID obligation and matching immutable University settlement. The rehearsal used the migration set shared by Pass 5 and Pass 6. Operational retirement of older saga formats still requires a retention, backlog and replay inventory.

The upgraded candidate passed all four release-readiness checks, four University and Student cases and five Banking end-to-end cases. These runs exercised both Chromium consoles, authoritative history with a stale or missing projection, and post-upgrade payments including rejection and hold release.

## Release disposition

The tested local fresh install and in-place upgrade cleared their gates. Workspace lint, strict type checking, all 561 unit tests, 14 disposable PostgreSQL and MongoDB checks, and diagram validation passed. Diagram validation reported three existing canvas-size warnings. Both Compose fixtures were stopped with the data mounts preserved.

The owner review covers the 65 remaining fitness entries. An external deployment also requires durable University storage and a tested restore, least-privilege credentials and operator identity, retention and replay evidence, and a sustained load test against the intended environment. PostgreSQL HA and automatic failover remain future work under the approved durability policy.

## Reproduce the verification

Use two disposable projects named `ibanking-pass7-*` with the default loopback ports. Build one project from each pinned runtime commit. Run one stack at a time, with the same images for external dependencies and the same CPU and memory allocations for Kafka and Debezium. This rehearsal used two active JVM processors each, a 128–256 MiB Kafka heap and a 96–256 MiB Debezium heap. Keep the same database pool, poll cadence and application parameters. Start with empty fixture volumes, healthy services and all five Banking CDC tasks running. Seed with `pnpm seed:local`. Run the benchmark before the fault suites and the large Student sync test.

Run the Pass 7 scripts against the runtime under test from the directory containing that fixture's Compose file. Set `$pass7Checkout` to the repository checkout containing the scripts. Provide the fixture's own Compose project name and interpolate its local credentials. Benchmarks generate isolated accounts, debts and status fixtures, so use disposable databases with the default port mappings.

```powershell
node "$pass7Checkout/scripts/release-benchmark.mjs"
node --test "$pass7Checkout/tests/release-readiness.test.mjs"
node --test "$pass7Checkout/tests/university-admin-sync.test.mjs"
$env:E2E_PROJECTION_FAULTS = '1'
pnpm test:e2e
pnpm test:integration
pnpm test:fault-injection
```

For an upgrade rehearsal, keep the reference databases and broker offsets. Upgrade Student first, verify the old Tuition caller still receives its legacy list, then deploy the new Tuition and University Web together. Verify the reference payment with `node scripts/release-benchmark.mjs --check-golden <reference-result.json>` after upgrading the runtime and restarting its workers. Use the existing [rollout sequence](architecture-remediation-roadmap.md#pass-6--remaining-bounded-context-cleanup-and-retirement) when deploying.

## Matched benchmark method

- Payment workload uses one warm-up payment, then 32 real tuition payments across independent wallets and obligations. Two eight-payment samples run at each of concurrency 1 and 4, in order 1/4/4/1. Each measured operation covers authenticated lookup, initiation, Mailpit OTP, verification, settlement and a posted history response. Login and fixture creation happen before the timer. The same 200 ms polling interval applies to OTP and terminal status throughout.
- Gateway status and history use 64 warm-up reads per endpoint and 256 reads per measured sample, with three samples at each of one and eight readers. The history fixture has one posted case for the payer.
- The shipped status DAO runs in its Payment image with the same 4,096-row dataset, eight-connection pool, 64 warm-up reads and 1,024 reads per sample used in the Pass 0 method. The benchmark records checkout elapsed time and peak waiters on its instrumented pool. Its network path is container-to-container. The [Pass 0 baseline](pass-0-baseline.md#performance-method) used a host loopback connection.
- Directory catch-up repeats 12 sweeps of the same 435-row source after its first apply. The large-corpus sync regression separately exercises more than 500 rows. The old truncated result is unsuitable for a throughput comparison against complete multi-page reconciliation.
- Active-hold age comes from sampled Account database timestamps. Projection delay compares the capture outbox stamp with the time MongoDB records the matching event. The retry figures are durable counters at completion, so they exclude retries that reset their counters and broker-level retransmissions.

The sample measures a single-host workload with small settlement cohorts. It sets no production capacity or latency target.

### Results on fresh databases

Throughput is operations per second. Read and payment rows report the median of the repeated samples. Each latency column shows the sample p95 and p99 in milliseconds. The sweep row describes one 12-operation sample. Raw samples are available in [benchmark data](pass-7-benchmark.json).

| Workload           | Concurrency | Pass 5 ops/s | Pass 6 ops/s | Change | Pass 5 p95 / p99 ms | Pass 6 p95 / p99 ms |
| ------------------ | ----------: | -----------: | -----------: | -----: | ------------------: | ------------------: |
| Full payment       |           1 |         0.79 |         0.89 | +12.7% |       1,837 / 1,837 |       1,365 / 1,365 |
| Full payment       |           4 |         2.50 |         2.84 | +13.8% |       1,659 / 1,659 |       1,707 / 1,707 |
| Gateway status     |           1 |       181.87 |       173.47 |  −4.6% |        7.89 / 10.06 |         7.64 / 9.58 |
| Gateway status     |           8 |       493.57 |       479.03 |  −2.9% |       23.95 / 28.13 |       27.19 / 35.08 |
| Gateway history    |           1 |        83.00 |        75.60 |  −8.9% |       16.50 / 19.22 |       16.87 / 24.46 |
| Gateway history    |           8 |       193.40 |       143.04 | −26.0% |       54.36 / 67.44 |       72.53 / 77.05 |
| Payment status DAO |           1 |        1,247 |        1,223 |  −1.9% |         1.14 / 1.62 |         1.18 / 1.67 |
| Payment status DAO |           8 |        2,970 |        2,980 |  +0.4% |         5.00 / 8.90 |        4.55 / 11.33 |
| Student sweep      |           1 |        14.95 |        17.14 | +14.6% |       87.13 / 87.13 |       78.70 / 78.70 |

| Signal                                                             |            Pass 5 |           Pass 6 |
| ------------------------------------------------------------------ | ----------------: | ---------------: |
| Maximum reported p95 checkout across status DAO samples            |          0.053 ms |         0.056 ms |
| Maximum reported p99 checkout across status DAO samples            |          0.329 ms |         0.369 ms |
| Peak pending checkout calls on the eight-connection benchmark pool |                 8 |                8 |
| Oldest observed active hold during healthy traffic                 |            978 ms |           534 ms |
| Active holds remaining in the matched payment cohort               |                 0 |                0 |
| Payment saga persisted attempt counter                             |                64 |               64 |
| Tuition work attempt counter / SMTP retries                        |             0 / 0 |            0 / 0 |
| Capture outbox to MongoDB p95 / p99                                | 87.42 / 120.05 ms | 87.73 / 88.42 ms |
| Student directory rows per second on complete 435-row sweeps       |             6,503 |            7,456 |

### Gateway read repeat

Ran the same 64 warm-up reads and six 256-read samples on each revision in reverse order after the full benchmark. Both runs served all 1,600 history reads with verified MongoDB enrichment. The post-test databases had 4,130 Payment rows on the reference and 4,153 on the candidate. Each reader queried one posted payment for its own payer.

| Workload        | Readers | Pass 5 ops/s | Pass 6 ops/s | Pass 5 p95 / p99 ms | Pass 6 p95 / p99 ms |
| --------------- | ------: | -----------: | -----------: | ------------------: | ------------------: |
| Gateway status  |       1 |       184.70 |       215.01 |         7.37 / 8.47 |         5.81 / 6.66 |
| Gateway status  |       8 |       409.22 |       434.96 |       31.35 / 38.86 |       30.38 / 35.37 |
| Gateway history |       1 |        74.57 |        85.81 |       17.52 / 24.67 |       15.12 / 17.78 |
| Gateway history |       8 |       139.63 |       194.82 |      74.65 / 102.96 |       58.74 / 66.91 |

At eight gateway history readers the candidate measured 26% slower in the first run and 40% faster in the repeat. The Banking history and Payment source paths were identical across these revisions. The conflicting samples leave history capacity inconclusive and warrant a controlled steady-state test with a larger history corpus before assigning an SLO.

The original Pass 0 host-loopback DAO check recorded 557–580 reads/s with one reader and 3,078–4,340 with eight. The archived ranges were 509–693 and 3,154–4,468 reads/s. The first eight-reader sample fell slightly below the archived range, and the two warm samples were within it. This historical comparison complements the same-host paired container measurements.
