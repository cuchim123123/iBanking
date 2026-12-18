# Pass 5 file inventory

Paths are relative to the repository root.

## Project records

- `PROGRESS.md` · Record Pass 5 evidence, remaining work, and the review stop.
- `README.md` · Explain core and profile search, enrichment, and the paused rebuild.
- `compose.microservices.yaml` · Pass the projection read/write mode to History Projection.

## history-projection-service

- `apps/history-projection-service/src/history-projection.module.ts` · Compose the payer-scoped owner read, coverage checks, and maintenance mode.
- `apps/history-projection-service/src/history-projection.resilience.spec.ts` · Retain projector replay coverage and move read fallback checks to the new contract tests.
- `apps/history-projection-service/src/presentation/http/dto/payment-history.dto.ts` · Validate explicit profile search scope.
- `apps/history-projection-service/src/presentation/http/payment-history.controller.ts` · Dispatch validated search and translate read availability errors.
- `apps/history-projection-service/src/presentation/http/payment-read-unavailable.filter.ts` · Return standard HTTP errors for Payment and optional profile search availability.
- `apps/history-projection-service/src/presentation/http/payment-timeline.controller.ts` · Use the same availability error mapping for timeline.
- `apps/history-projection-service/src/projection/application/commands/project-domain-event/payment-case-projection.mapper.ts` · Keep the historical beneficiary label separate from current profile names.
- `apps/history-projection-service/src/projection/application/ports/authoritative-payment-read.port.ts` · Define Payment history, sequence, and read availability contracts.
- `apps/history-projection-service/src/projection/application/ports/authoritative-read-client.port.ts` · Remove the application port exposing wire messages.
- `apps/history-projection-service/src/projection/application/ports/payment-history.dao.port.ts` · Separate projected enrichment from payer-scoped history DTOs.
- `apps/history-projection-service/src/projection/application/ports/payment-read-views.ts` · Define framework-independent read DTO fields.
- `apps/history-projection-service/src/projection/application/ports/payment-status.dao.port.ts` · Represent an unknown OTP deadline explicitly.
- `apps/history-projection-service/src/projection/application/ports/payment-timeline.dao.port.ts` · Define a pure application timeline view.
- `apps/history-projection-service/src/projection/application/ports/read-model-watermark.port.ts` · Narrow telemetry to actual route outcomes.
- `apps/history-projection-service/src/projection/application/queries/cqrs-read-routers.spec.ts` · Cover stale rows, missing pages, rebuild races, and independent search availability.
- `apps/history-projection-service/src/projection/application/queries/cqrs-read-routers.ts` · Use owner results and verify sequence and generation before using projection data.
- `apps/history-projection-service/src/projection/application/queries/payment-timeline.handler.ts` · Read through the timeline port without importing transport types.
- `apps/history-projection-service/src/projection/application/shared/normalize-public-payment-status.ts` · Normalize a pending expiry only when a deadline is known.
- `apps/history-projection-service/src/projection/application/shared/projection-sequence.ts` · Advance contiguous sequence coverage independently of the MongoDB driver.
- `apps/history-projection-service/src/projection/infrastructure/clients/authoritative-fallback-payment.dao.spec.ts` · Retire tests of the old client that treated read errors as missing.
- `apps/history-projection-service/src/projection/infrastructure/clients/authoritative-fallback-payment.dao.ts` · Remove the fallback that guessed deadlines and swallowed dependency errors.
- `apps/history-projection-service/src/projection/infrastructure/clients/grpc-payment-client.adapter.ts` · Replace the old unscoped read adapter.
- `apps/history-projection-service/src/projection/infrastructure/clients/grpc-payment-read.dao.ts` · Map payer-scoped Payment RPC results, owner search, and availability.
- `apps/history-projection-service/src/projection/infrastructure/logging/read-model-observability.ts` · Keep route logging in infrastructure.
- `apps/history-projection-service/src/projection/infrastructure/messaging/projector.runner.ts` · Suspend MongoDB writer consumption in write-owner mode.
- `apps/history-projection-service/src/projection/infrastructure/persistence/dao/mongo-payment-history.dao.ts` · Load enrichment by payer and ID and preserve explicit profile search.
- `apps/history-projection-service/src/projection/infrastructure/persistence/dao/mongo-payment-status.dao.ts` · Keep a missing projected OTP deadline unknown.
- `apps/history-projection-service/src/projection/infrastructure/persistence/mongo-payment-projection.repository.ts` · Delegate sequence progression to the application policy.
- `apps/history-projection-service/src/projection/infrastructure/persistence/postgres-read-model-snapshot.ts` · Read Payment and coverage data from a consistent PostgreSQL snapshot.
- `apps/history-projection-service/src/projection/infrastructure/persistence/read-model-rebuilder.service.spec.ts` · Check atomic replacement and generation advancement through the new snapshot boundary.
- `apps/history-projection-service/src/projection/infrastructure/persistence/read-model-rebuilder.service.ts` · Rebuild cases from owner data and retained evidence with a generation increment.
- `apps/history-projection-service/src/rebuild-read-model.ts` · Wire the snapshot adapter and require paused-writer mode for the operator command.

## payment-service

- `apps/payment-service/prisma/schema.prisma` · Map the optional Banking-owned beneficiary snapshot.
- `apps/payment-service/src/main.ts` · Register and authorize the additive Payment read RPCs.
- `apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.handler.ts` · Save a provider-supplied display label and publish it through the compatible event.
- `apps/payment-service/src/payment/application/ports/payment-history.port.ts` · Define authoritative history filters, records, and sequence reads.
- `apps/payment-service/src/payment/application/ports/payment-inquiry.port.ts` · Define scoped Payment status and timeline read views.
- `apps/payment-service/src/payment/application/ports/payment.ports.ts` · Carry an optional beneficiary label over the existing University lookup port.
- `apps/payment-service/src/payment/application/queries/authoritative-payment/authoritative-payment.queries.ts` · Remove aggregate-based query orchestration and its transport dependencies.
- `apps/payment-service/src/payment/application/queries/get-payer-watermark/get-payer-watermark.handler.ts` · Dispatch the owner sequence read.
- `apps/payment-service/src/payment/application/queries/get-payer-watermark/get-payer-watermark.query.ts` · Carry the authenticated payer scope for a sequence read.
- `apps/payment-service/src/payment/application/queries/inspect-payment-timeline/inspect-payment-timeline.handler.ts` · Dispatch the owner timeline read.
- `apps/payment-service/src/payment/application/queries/inspect-payment-timeline/inspect-payment-timeline.query.ts` · Carry payment identity and optional payer scope for timeline inquiry.
- `apps/payment-service/src/payment/application/queries/inspect-payment/inspect-payment.handler.ts` · Dispatch the owner payment inquiry.
- `apps/payment-service/src/payment/application/queries/inspect-payment/inspect-payment.query.ts` · Carry the payment inquiry identity and scope.
- `apps/payment-service/src/payment/application/queries/list-payment-history/list-payment-history.handler.ts` · Dispatch paginated authoritative history.
- `apps/payment-service/src/payment/application/queries/list-payment-history/list-payment-history.query.ts` · Declare the owner history use-case input.
- `apps/payment-service/src/payment/domain/payment.entity.ts` · Store the optional beneficiary name as immutable payment data.
- `apps/payment-service/src/payment/infrastructure/clients/http-university-client.adapter.spec.ts` · Check trusted label mapping and omission of identifier placeholders.
- `apps/payment-service/src/payment/infrastructure/clients/http-university-client.adapter.ts` · Map the University display value into the Banking snapshot label.
- `apps/payment-service/src/payment/infrastructure/persistence/migrations/0008_payment_history_cursor_index.sql` · Add a payer-scoped keyset order index.
- `apps/payment-service/src/payment/infrastructure/persistence/migrations/0009_payment_beneficiary_snapshot.sql` · Expand Payment storage with a nullable validated beneficiary name.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-history.dao.ts` · Use indexed keysets, literal filtering, and one owner snapshot for page and sequence.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-inquiry.dao.ts` · Read scoped status and saga timeline without loading aggregates.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository.ts` · Save and reconstitute the immutable beneficiary snapshot.
- `apps/payment-service/src/payment/payment.module.ts` · Inject the scoped read adapters and dedicated handlers.
- `apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.spec.ts` · Check scope, exact timestamps, legacy requests, and availability mapping.
- `apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.ts` · Keep recovery separate from read RPC mapping.
- `apps/payment-service/src/payment/presentation/grpc/payment-read-grpc.controller.ts` · Validate and map the owner read handlers to gRPC.

## web

- `apps/web/src/api/banking.ts` · Send the explicit profile search scope when requested.
- `apps/web/src/features/payments/payment-history-item.tsx` · Render transaction details and timeline separately from dashboard orchestration.
- `apps/web/src/features/payments/use-payment-completion.ts` · Coordinate refresh and deduplicate completion notifications.
- `apps/web/src/features/payments/use-payment-timeline.ts` · Guard timeline responses against expired requests.
- `apps/web/src/hooks/use-banking-events.ts` · Resume a single reconnect loop and notify the UI after reconnect.
- `apps/web/src/hooks/use-payment-history.ts` · Keep paging on applied filters and fence delayed page responses.
- `apps/web/src/hooks/use-tuition-lookup.ts` · Confirm paid tuition with the matching owner result before marking refresh complete.
- `apps/web/src/pages/dashboard.tsx` · Connect separated UI and completion state, and expose both search scopes.
- `apps/web/src/styles/app.css` · Fit the history search scope control into the filter form.

## Documentation

- `docs/03-architecture-and-boundaries.md` · Describe owner reads and optional projection enrichment.
- `docs/06-api-design.md` · Document the financial and profile search contracts.
- `docs/13-operations-runbook.md` · Document writer pause, rebuild, and Kafka replay.
- `docs/architecture-remediation-roadmap.md` · Record approved Pass 5 search and rebuild decisions.
- `docs/diagrams/02-erd.dbml` · Model the nullable beneficiary snapshot in Payment.
- `docs/diagrams/previews/02-banking-erd.svg` · Regenerate the Payment schema preview.
- `docs/diagrams/previews/02-cross-context-erd.svg` · Regenerate the Payment schema preview.
- `docs/diagrams/previews/02-physical-erd.svg` · Regenerate the Payment schema preview.
- `docs/diagrams/previews/manifest.json` · Refresh schema preview fingerprints.
- `docs/openapi.yaml` · Describe payer history, search scopes, and supported status filters.
- `docs/pass-5-change-index.md` · List every touched path and describe its change.
- `docs/pass-5-results.md` · Record verification, deployment prerequisites, and remaining measurements.
- `docs/provider-boundary-follow-up.md` · Record University-specific dependencies and a future migration path.

## Shared contracts

- `packages/contracts/events.ts` · Export the status validator for the Payment read adapter.
- `packages/contracts/grpc.ts` · Add compatible scoped read RPC envelopes.
- `packages/contracts/proto/ibanking/payment/v1/payment_service.proto` · Define the additive Payment read RPCs and snapshot fields.

## Tests

- `tests/e2e-app.test.mjs` · Verify stale and missing projection, scoped search, and authoritative financial state through the gateway.
- `tests/pass0-database.integration.ts` · Convert the historical defect and verify rebuild and cursor behavior on real stores.
- `tests/pass0-regression.spec.ts` · Replace the stale empty-history reproduction with a positive regression.
- `tests/support/architecture-baseline.json` · Remove resolved architecture defects without changing the checker.
- `tests/support/pass0-containers.ts` · Allow controlled commands inside the disposable MongoDB fixture.
