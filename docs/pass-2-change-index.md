# Pass 2 change index

Paths are relative to the repository root.

## Account

- `apps/account-service/migrations/0007_bind_command_identity.sql` · Added. Add optional semantic identity hash while preserving the legacy digest.
- `apps/account-service/prisma/schema.prisma` · Updated. Add optional semantic identity hash while preserving the legacy digest.
- `apps/account-service/src/account/account.module.ts` · Updated. Compose the application handlers and adapters.
- `apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/application/commands/capture-reservation/capture-reservation.handler.ts` · Updated. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/account-service/src/account/application/commands/process-account-saga-command/process-account-saga-command.handler.ts` · Added. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/account-service/src/account/application/commands/process-saga-command/process-account-saga-command.handler.ts` · Removed. Remove the superseded handler or transport path.
- `apps/account-service/src/account/application/commands/release-reservation/release-reservation.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/application/commands/release-reservation/release-reservation.handler.ts` · Updated. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/application/commands/reserve-funds/reserve-funds.handler.ts` · Updated. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/account-service/src/account/application/commands/shared/account-outbox-event.factory.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/application/commands/update-customer-account/update-customer-account.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/application/ports/account-settlement.port.ts` · Added. Expose a bounded application repository, evidence, or transaction contract.
- `apps/account-service/src/account/application/ports/account.ports.ts` · Updated. Expose a bounded application repository, evidence, or transaction contract.
- `apps/account-service/src/account/application/queries/get-reservation/get-reservation.handler.ts` · Updated. Read a purpose-built DTO through the owner read port.
- `apps/account-service/src/account/domain/account.entity.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/domain/account.entity.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/account-service/src/account/domain/fund-reservation.entity.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/account-service/src/account/infrastructure/messaging/account-command.consumer.spec.ts` · Added. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/infrastructure/messaging/account-command.consumer.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/account-service/src/account/infrastructure/messaging/account-kafka.runner.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/infrastructure/messaging/account-kafka.runner.ts` · Updated. Validate, map, or transport messages at the adapter boundary.
- `apps/account-service/src/account/infrastructure/messaging/account-saga-wire.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/account-service/src/account/infrastructure/persistence/postgres-account-settlement.unit-of-work.ts` · Added. Bind owner reads and atomic writes to PostgreSQL.
- `apps/account-service/src/account/infrastructure/persistence/postgres-account.repository.ts` · Updated. Bind owner reads and atomic writes to PostgreSQL.
- `apps/account-service/src/account/infrastructure/persistence/postgres-consumer-inbox.repository.ts` · Updated. Persist and compare replay identity independently from the legacy hash.
- `apps/account-service/src/account/infrastructure/persistence/postgres-reservation.dao.ts` · Added. Read committed owner evidence without reconstructing a write aggregate.
- `apps/account-service/src/account/presentation/grpc/account-grpc.controller.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/account-service/src/account/presentation/grpc/account-grpc.controller.ts` · Updated. Validate, map, or transport messages at the adapter boundary.
- `apps/account-service/src/account/presentation/messaging/account-command.consumer.spec.ts` · Removed. Remove the superseded handler or transport path.
- `apps/account-service/src/account/presentation/messaging/account-command.consumer.ts` · Removed. Remove the superseded handler or transport path.
- `apps/account-service/src/main.ts` · Updated. Compose the application handlers and adapters.

## Ledger

- `apps/ledger-service/prisma/schema.prisma` · Updated. Add optional semantic identity hash while preserving the legacy digest.
- `apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/ledger-service/src/ledger/application/commands/post-capture-journal/post-capture-journal.handler.ts` · Updated. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/ledger-service/src/ledger/application/commands/process-ledger-command/process-ledger-saga-command.handler.ts` · Removed. Remove the superseded handler or transport path.
- `apps/ledger-service/src/ledger/application/commands/process-ledger-saga-command/process-ledger-saga-command.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/ledger-service/src/ledger/application/commands/process-ledger-saga-command/process-ledger-saga-command.handler.ts` · Added. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/ledger-service/src/ledger/application/ports/consumer-inbox.port.ts` · Updated. Expose a bounded application repository, evidence, or transaction contract.
- `apps/ledger-service/src/ledger/application/ports/journal-read.port.ts` · Added. Expose a bounded application repository, evidence, or transaction contract.
- `apps/ledger-service/src/ledger/application/ports/journal.repository.port.ts` · Updated. Expose a bounded application repository, evidence, or transaction contract.
- `apps/ledger-service/src/ledger/application/ports/ledger-account.repository.port.ts` · Updated. Expose a bounded application repository, evidence, or transaction contract.
- `apps/ledger-service/src/ledger/application/ports/ledger-unit-of-work.port.ts` · Updated. Expose a bounded application repository, evidence, or transaction contract.
- `apps/ledger-service/src/ledger/application/queries/get-journal/get-journal.handler.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/ledger-service/src/ledger/application/queries/get-journal/get-journal.handler.ts` · Updated. Read a purpose-built DTO through the owner read port.
- `apps/ledger-service/src/ledger/domain/entities/journal.entity.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/ledger-service/src/ledger/infrastructure/messaging/ledger-command.consumer.spec.ts` · Added. Verify updated contracts, ownership, and recovery behavior.
- `apps/ledger-service/src/ledger/infrastructure/messaging/ledger-command.consumer.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/ledger-service/src/ledger/infrastructure/messaging/ledger-kafka.runner.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/ledger-service/src/ledger/infrastructure/messaging/ledger-kafka.runner.ts` · Updated. Validate, map, or transport messages at the adapter boundary.
- `apps/ledger-service/src/ledger/infrastructure/messaging/ledger-saga-wire.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/ledger-service/src/ledger/infrastructure/persistence/migrations/0004_bind_command_identity.sql` · Added. Add optional semantic identity hash while preserving the legacy digest.
- `apps/ledger-service/src/ledger/infrastructure/persistence/postgres-consumer-inbox.repository.ts` · Updated. Persist and compare replay identity independently from the legacy hash.
- `apps/ledger-service/src/ledger/infrastructure/persistence/postgres-journal.dao.ts` · Added. Read committed owner evidence without reconstructing a write aggregate.
- `apps/ledger-service/src/ledger/infrastructure/persistence/postgres-ledger.unit-of-work.ts` · Updated. Bind owner reads and atomic writes to PostgreSQL.
- `apps/ledger-service/src/ledger/ledger.module.ts` · Updated. Compose the application handlers and adapters.
- `apps/ledger-service/src/ledger/presentation/grpc/ledger-grpc.controller.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/ledger-service/src/ledger/presentation/messaging/ledger-command.consumer.spec.ts` · Removed. Remove the superseded handler or transport path.
- `apps/ledger-service/src/ledger/presentation/messaging/ledger-command.consumer.ts` · Removed. Remove the superseded handler or transport path.
- `apps/ledger-service/src/main.ts` · Updated. Compose the application handlers and adapters.

## Payment

- `apps/payment-service/src/main.ts` · Updated. Compose the application handlers and adapters.
- `apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.command.ts` · Added. Define the typed use-case input and outcome.
- `apps/payment-service/src/payment/application/commands/process-saga-reply/process-saga-reply.handler.ts` · Updated. Coordinate the use case through scoped ports and invoke domain behavior.
- `apps/payment-service/src/payment/application/ports/participant-evidence.port.ts` · Added. Expose a bounded application repository, evidence, or transaction contract.
- `apps/payment-service/src/payment/application/ports/saga-reply.unit-of-work.port.ts` · Added. Expose a bounded application repository, evidence, or transaction contract.
- `apps/payment-service/src/payment/application/saga/payment-saga.orchestrator.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/payment-service/src/payment/application/saga/payment-saga.orchestrator.ts` · Updated. Prepare or recover saga effects using durable evidence and fenced state.
- `apps/payment-service/src/payment/application/saga/record-posted-payment.ts` · Added. Prepare or recover saga effects using durable evidence and fenced state.
- `apps/payment-service/src/payment/application/saga/saga-command.dispatcher.ts` · Updated. Prepare or recover saga effects using durable evidence and fenced state.
- `apps/payment-service/src/payment/domain/participant-evidence.ts` · Added. Encapsulate identity, financial transitions, and their invariants.
- `apps/payment-service/src/payment/domain/payment-saga.entity.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/payment-service/src/payment/domain/payment-state.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/payment-service/src/payment/domain/payment.entity.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/payment-service/src/payment/domain/payment.entity.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/payment-service/src/payment/domain/states/payment-state.ts` · Updated. Encapsulate identity, financial transitions, and their invariants.
- `apps/payment-service/src/payment/infrastructure/clients/grpc-participant-evidence.adapter.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-kafka.runner.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-kafka.runner.ts` · Updated. Validate, map, or transport messages at the adapter boundary.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer.spec.ts` · Added. Verify updated contracts, ownership, and recovery behavior.
- `apps/payment-service/src/payment/infrastructure/messaging/payment-saga-reply.consumer.ts` · Added. Validate, map, or transport messages at the adapter boundary.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-saga-reply.unit-of-work.ts` · Added. Bind owner reads and atomic writes to PostgreSQL.
- `apps/payment-service/src/payment/payment.module.ts` · Updated. Compose the application handlers and adapters.
- `apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer.spec.ts` · Removed. Remove the superseded handler or transport path.
- `apps/payment-service/src/payment/presentation/messaging/payment-saga-reply.consumer.ts` · Removed. Remove the superseded handler or transport path.

## Shared contracts and transport

- `packages/contracts/grpc.ts` · Updated. Expose additive Account reservation inquiry response fields.
- `packages/contracts/proto/ibanking/account/v1/account_service.proto` · Updated. Add optional Account inquiry fields without reusing existing field numbers.
- `packages/contracts/saga-commands.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `packages/contracts/saga-commands.ts` · Updated. Define discriminated command and reply schemas and semantic validation.
- `packages/runtime/kafka-consumer.runner.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `packages/runtime/kafka-consumer.runner.ts` · Updated. Expose the actual broker routing key to consumers.

## Regression, integration, and browser tests

- `tests/distributed-kafka-saga.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `tests/distributed-saga-fault-injection.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `tests/distributed-saga-grpc.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `tests/distributed-systems-correctness.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `tests/e2e-app.test.mjs` · Updated. Drive SSE catch-up with a real payment, assert the administrative write restriction, and exercise a real Chromium payment and history flow.
- `tests/integration/phase1-db-integrity.integration.ts` · Updated. Exercise the updated use cases through PostgreSQL and supported fixtures.
- `tests/integration/phase2-saga-messaging.integration.ts` · Updated. Exercise the updated use cases through PostgreSQL and supported fixtures.
- `tests/integration/phase3-university-reconciliation.integration.ts` · Updated. Exercise the updated use cases through PostgreSQL and supported fixtures.
- `tests/integration/phase4-notification-projection.integration.ts` · Updated. Check the actual status read result without casting to a broader application DTO.
- `tests/integration/phase5-concurrency-optimization.integration.ts` · Updated. Exercise the updated use cases through PostgreSQL and supported fixtures.
- `tests/integration/phase7-performance-cdc-saga.integration.ts` · Updated. Exercise the updated use cases through PostgreSQL and supported fixtures.
- `tests/microservices-compose.test.mjs` · Updated. Read the financial owner databases after live recovery and duplicate callbacks.
- `tests/microservices-concurrency.spec.ts` · Updated. Verify updated contracts, ownership, and recovery behavior.
- `tests/pass0-database.integration.ts` · Updated. Exercise real PostgreSQL rollback, replay, proof, guard retention, and legacy hash compatibility.
- `tests/pass0-regression.spec.ts` · Updated. Require a real Ledger journal ID in the reply contract.
- `tests/support/account-settlement-fixture.ts` · Added. Build fixture state through the current use cases and authoritative evidence.
- `tests/support/architecture-baseline.json` · Updated. Remove resolved entries under the unchanged fitness checker.
- `tests/support/assert-financial-state.mjs` · Added. Verify exact Payment, Account, Ledger and University state after injected failures.
- `tests/support/fund-reservation-fixture.ts` · Added. Build fixture state through the current use cases and authoritative evidence.
- `tests/support/saga-reply-fixture.ts` · Added. Build fixture state through the current use cases and authoritative evidence.
- `tests/support/university-evidence-fixture.ts` · Updated. Build fixture state through the current use cases and authoritative evidence.
- `tests/university-fault-injection.test.mjs` · Updated. Recreate only the isolated proxy and worker, compare durable owner state, and replay the original closure evidence.

## Documentation and tooling

- `.gitattributes` · Added. Keep bind-mounted Linux entrypoints in LF across Windows checkouts.
- `docs/architecture-remediation-roadmap.md` · Updated. Record the approved database and rollout decisions.
- `docs/diagrams/02-erd.dbml` · Updated. Synchronize the physical model and generated preview evidence.
- `docs/diagrams/erd-connectors.md` · Updated. Synchronize the physical model and generated preview evidence.
- `docs/diagrams/previews/02-physical-erd.svg` · Updated. Synchronize the physical model and generated preview evidence.
- `docs/diagrams/previews/manifest.json` · Updated. Synchronize the physical model and generated preview evidence.
- `docs/pass-1-results.md` · Updated. Add the isolated-stack retest and cleanup result.
- `docs/pass-2-change-index.md` · Added. List the files in the review.
- `docs/pass-2-results.md` · Added. Record remediation, benchmark and full-stack evidence.
- `docs/pass-2-wire-compatibility.md` · Added. Define the additive rollout and criteria for retiring old readers.
- `PROGRESS.md` · Updated. Record the pass outcome and remaining verification.
