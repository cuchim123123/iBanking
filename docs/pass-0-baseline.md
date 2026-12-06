# Pass 0 baseline · 6 December 2026

Measured against `acbc24e4f4970b90a4f5ea55d1b522ebf6b53950` plus the four pre-existing working-tree edits. The payment-platform generalization proposal is outside this roadmap. The runtime comparison point is the exact audited working tree. Pass 0 adds tests, documentation and corrected schema diagrams.

## Repeat the checks

From the repository root with the locked pnpm dependencies installed, run:

```sh
pnpm lint
pnpm typecheck
pnpm exec tsc -p tsconfig.pass0.json
pnpm test:unit
pnpm diagrams:validate
pnpm exec vitest run -c vitest.pass0.config.ts
```

The last command requires a running local Docker engine and cached `postgres:16.15-alpine` and `mongo:7` images. Fetch missing images with `docker pull postgres:16.15-alpine` and `docker pull mongo:7`. The suite uses random container names, Docker-assigned loopback ports, tmpfs data directories and disposable fixtures. All connections target those containers. The PostgreSQL fixture creates independent Tuition, Account and Payment databases using their existing migrations. The MongoDB fixture is standalone for the read check. The suite stops the container IDs it created. If interrupted before teardown, identify only the containers from that run using `docker ps --filter name=ibanking-pass0-`. The usual unit and integration commands omit this fixture suite.

Select the benchmark in isolation with `pnpm exec vitest run -c vitest.pass0.config.ts -t "records PostgreSQL status DAO" --silent=false --reporter=verbose`. Use the same image build, Docker resources, workload and a quiet host for comparisons.

## Regression evidence

These tests deliberately assert specific current defects so Pass 0 can be compared and repeated. Setup errors fail normally. A pass that fixes a defect replaces the characterization with assertions for the intended behavior.

| Finding                         | Test and coverage                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Late University acceptance      | The real `DecideConfirmationHandler` runs against the migrated PostgreSQL database. A separate connection locks the obligation. `pg_blocking_pids` confirms the decision is waiting before the cutoff, then the database clock advances past it. The test checks the committed terminal decision, settlement stamp and obligation update. An offline simulation also exercises an eligible pre-cutoff control. |
| Cascading financial deletion    | In a disposable PostgreSQL transaction, `PostgresCustomerRepository.delete` removes the reservation and operation under the existing FK rules. The fixture rolls back. Route authorization is outside this test.                                                                                                                                                                                               |
| Stale history                   | A PostgreSQL success row and payer watermark are ahead of an isolated MongoDB watermark. The production status DAO, Mongo read DAOs and read router are exercised. The test deliberately creates the lagged state. It does not measure broker or projector latency.                                                                                                                                            |
| Closure conflict classification | The unit regression passes a mocked HTTP 409 response through both production partner adapters. It asserts the definitive-decline classification. The test stops at the decision and never queues release.                                                                                                                                                                                                     |
| Incomplete ledger response      | The unit regression feeds a missing-journal success to the existing wire schema. It verifies parse acceptance. It does not publish a message or advance a payment.                                                                                                                                                                                                                                             |

End-to-end payment flows, callback and Kafka failure schedules, production roles, Redis recovery, and large-scale load are separate checks for the passes that change those paths. The disposable suite characterizes local persistence and reads. It does not qualify the full distributed deployment.

## Architecture fitness

`tests/architecture-boundaries.spec.ts` uses the TypeScript parser and module resolver for inward dependency checks, including type-only edges and edges through shared barrels. It also checks service imports, direct persistence access from presentation, environment and clock access, command filenames and adjacency, handler entry points and selected query write-port dependencies. The 204 keyed pre-existing exceptions in `tests/support/architecture-baseline.json` are the starting debt. Resolve new offenses and remove resolved entries in the same PR. Negative fixtures exercise the checker.

Static checks cannot establish aggregate authority, SQL correctness, the quality of a port, transaction ownership, adapter thinness or cohesion. The [roadmap](architecture-remediation-roadmap.md) requires those review artifacts and tests on every pass.

## Performance method

Use a migrated local Payment database, 4,096 payments for one payer, an analyzed table, an eight-connection node-postgres pool and 64 warm-up reads. Run 1,024 payer-scoped status reads per sample through `PostgresPaymentStatusDao.findStatus`. Take three samples at concurrency 1 and 8. Measure each call's elapsed time including pool and loopback transport. Throughput divides completed reads by wall time. Report p50, p95 and p99 in milliseconds. This dataset characterizes one DAO and one access pattern. It does not establish capacity for the API, saga, Kafka, MongoDB, Redis, SMTP or the deployment.

### Recorded measurements

Node 22.21.0, pnpm 10.33.2 and Docker Desktop Engine 29.9.1 on Windows. Docker reported x86-64, 16 CPUs and 7.44 GiB memory. The PostgreSQL image ID begins `sha256:0cefaabd882e4`. The MongoDB image used for the separate history run begins `sha256:9896df581dfd`.

| Concurrency | Sample | p50 ms | p95 ms | p99 ms | Reads/s |
| ----------: | -----: | -----: | -----: | -----: | ------: |
|           1 |      1 |  1.875 |  2.628 |  3.274 |     509 |
|           1 |      2 |  1.596 |  2.425 |  3.087 |     590 |
|           1 |      3 |  1.375 |  1.890 |  2.325 |     693 |
|           8 |      1 |  2.290 |  3.920 |  5.593 |   3,154 |
|           8 |      2 |  1.891 |  2.526 |  3.403 |   3,763 |
|           8 |      3 |  1.724 |  2.166 |  3.145 |   4,468 |

The variation across samples is part of the baseline. Use paired runs and distributions instead of setting a pass/fail latency threshold from one host measurement.

## Diagram corrections

The PostgreSQL model now includes `account_watermarks` and the MongoDB model includes `account_balance_snapshots`. Each is owned by its existing context. The model distinguishes the Account balance sequence from the Payment sequence. Both generators use the existing schema sources. The size validator still warns about the cross-context ERD, payment-state and payment-sequence previews.

See the [roadmap](architecture-remediation-roadmap.md#decisions-before-later-work) for later decisions. The next step is the Pass 1 review.
