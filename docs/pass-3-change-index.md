# Pass 3 file inventory

Paths are relative to the repository root.

## Configuration and progress

- `.env.example` · Document the optional separate recovery credential.
- `PROGRESS.md` · Record the verification and review checkpoint.
- `compose.microservices.yaml` · Pass the recovery credential to Reconciliation. The Account environment edit predates this pass.

## notification-service

- `apps/notification-service/prisma/schema.prisma` · Map the persisted logical delivery attempt.
- `apps/notification-service/src/main.ts` · Wire runtime settings and the updated adapters.
- `apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.command.ts` · Define the framework-independent email job and result.
- `apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.handler.spec.ts` · Verify OTP and receipt outcomes, deduplication and retry persistence.
- `apps/notification-service/src/notification/application/commands/process-email-job/process-email-job.handler.ts` · Orchestrate claim, send and fenced completion across explicit transactions.
- `apps/notification-service/src/notification/application/policies/email-retry-dlq.policy.ts` · Remove application-layer Kafka policy and retain retry timing in the messaging adapter.
- `apps/notification-service/src/notification/application/ports/notification-outbox.port.ts` · Define notification result and continuation writes.
- `apps/notification-service/src/notification/application/ports/notification-unit-of-work.port.ts` · Require the transactional delivery store, outbox and database clock.
- `apps/notification-service/src/notification/application/ports/verification-client.port.ts` · Represent OTP delivery claims without gRPC message types.
- `apps/notification-service/src/notification/domain/entities/email-delivery.entity.spec.ts` · Test valid delivery transitions and stale completion rejection.
- `apps/notification-service/src/notification/domain/entities/email-delivery.entity.ts` · Own delivery states, logical attempts and lease generation checks.
- `apps/notification-service/src/notification/infrastructure/grpc/grpc-verification.adapter.ts` · Map Verification RPC replies to application outcomes.
- `apps/notification-service/src/notification/infrastructure/messaging/email-retry-dlq.policy.ts` · Remove application-layer Kafka policy and retain retry timing in the messaging adapter.
- `apps/notification-service/src/notification/infrastructure/messaging/notification-kafka.runner.spec.ts` · Verify runner behavior after a durable retry and for invalid messages.
- `apps/notification-service/src/notification/infrastructure/messaging/notification-kafka.runner.ts` · Dispatch email work and acknowledge once its continuation is durable.
- `apps/notification-service/src/notification/infrastructure/persistence/migrations/0004_email_delivery_job_attempt.sql` · Add the nullable logical attempt column for compatible expansion.
- `apps/notification-service/src/notification/infrastructure/persistence/postgres-email-delivery.repository.ts` · Lock by dedupe key and persist the lease and logical attempt.
- `apps/notification-service/src/notification/infrastructure/persistence/postgres-notification-outbox.repository.ts` · Write retry or redacted DLQ messages with the result in one transaction.
- `apps/notification-service/src/notification/infrastructure/persistence/postgres-notification.unit-of-work.ts` · Bind notification stores and clock to one PostgreSQL transaction.
- `apps/notification-service/src/notification/notification.module.ts` · Compose the email use case and transaction-scoped adapters.

## payment-service

- `apps/payment-service/src/main.ts` · Wire runtime settings and the updated adapters.
- `apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.command.ts` · Identify scheduled or operator recovery as evidence sources.
- `apps/payment-service/src/payment/application/commands/apply-university-outcome/apply-university-outcome.handler.ts` · Protect live operator leases while reusing the owner decision path.
- `apps/payment-service/src/payment/application/commands/recover-university-outcome/recover-university-outcome.command.ts` · Define the Payment recovery input and outcome.
- `apps/payment-service/src/payment/application/commands/recover-university-outcome/recover-university-outcome.handler.spec.ts` · Test owner evidence binding and contradictory export rejection.
- `apps/payment-service/src/payment/application/commands/recover-university-outcome/recover-university-outcome.handler.ts` · Inquire with University and reject contradictory evidence before applying a decision.
- `apps/payment-service/src/payment/payment.module.ts` · Compose Payment recovery with the existing gateway and settlement handler.
- `apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.spec.ts` · Check the protobuf default for an omitted export.
- `apps/payment-service/src/payment/presentation/grpc/payment-grpc.controller.ts` · Validate the recovery RPC and dispatch the owner command.

## reconciliation-service

- `apps/reconciliation-service/src/reconciliation.resilience.spec.ts` · Exercise the updated worker and audit dependencies.
- `apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.command.ts` · Separate scheduled recovery from manual audits.
- `apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.handler.spec.ts` · Verify matched and quarantined pages and audit-only manual execution.
- `apps/reconciliation-service/src/reconciliation/application/commands/reconcile-terminals/reconcile-terminals.handler.ts` · Compare terminal evidence, coordinate owner inquiry, and commit a durable scan page.
- `apps/reconciliation-service/src/reconciliation/application/commands/redrive-payment-outcome/redrive-payment-outcome.command.ts` · Bind a request ID, payment, actor and reason to manual recovery.
- `apps/reconciliation-service/src/reconciliation/application/commands/redrive-payment-outcome/redrive-payment-outcome.handler.ts` · Admit the audit request before forwarding recovery to Payment.
- `apps/reconciliation-service/src/reconciliation/application/ports/clients/account-client.port.ts` · Expose reservation and account identity for reconciliation.
- `apps/reconciliation-service/src/reconciliation/application/ports/clients/payment-recovery.port.ts` · Define owner recovery over a narrow application port.
- `apps/reconciliation-service/src/reconciliation/application/ports/clients/university-terminal-export.port.ts` · Expose the completed-window resume cursor.
- `apps/reconciliation-service/src/reconciliation/application/ports/repositories/reconciliation-audit.repository.port.ts` · Add idempotent admission for operator requests.
- `apps/reconciliation-service/src/reconciliation/application/ports/repositories/terminal-scan.port.ts` · Define atomic page, quarantine and checkpoint persistence.
- `apps/reconciliation-service/src/reconciliation/application/records/reconciliation-page.record.spec.ts` · Verify deterministic audit record inputs.
- `apps/reconciliation-service/src/reconciliation/application/records/reconciliation-page.record.ts` · Accept explicit identity and time for page creation.
- `apps/reconciliation-service/src/reconciliation/domain/policies/reconciliation.policies.ts` · Evaluate reservation and balanced journal evidence.
- `apps/reconciliation-service/src/reconciliation/infrastructure/clients/grpc-account-client.adapter.ts` · Map reservation and account identity from the owner response.
- `apps/reconciliation-service/src/reconciliation/infrastructure/clients/grpc-payment-client.adapter.ts` · Call Payment recovery and validate its outcome.
- `apps/reconciliation-service/src/reconciliation/infrastructure/clients/university-terminal.client.ts` · Read the incremental University response.
- `apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-discrepancy.repository.ts` · Insert unresolved discrepancies in a conflict-safe batch.
- `apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-reconciliation-audit.repository.ts` · Admit requests idempotently and write reconciliation audit details.
- `apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-reconciliation.repositories.spec.ts` · Verify persistence mappings against the updated audit records.
- `apps/reconciliation-service/src/reconciliation/infrastructure/persistence/postgres-terminal-scan.ts` · Atomically advance the checkpoint and persist audit records.
- `apps/reconciliation-service/src/reconciliation/infrastructure/scheduling/reconciliation.runner.ts` · Dispatch scheduled scans without an in-memory checkpoint.
- `apps/reconciliation-service/src/reconciliation/presentation/http/payment-outcome-redrive.controller.ts` · Expose the separately authorized admin endpoint.
- `apps/reconciliation-service/src/reconciliation/presentation/http/reconciliation-operator.guard.ts` · Require a distinct Payment operator credential.
- `apps/reconciliation-service/src/reconciliation/reconciliation.module.ts` · Compose scan, owner ports, operator guard and redrive.

## tuition

- `apps/tuition/src/tuition/application/queries/terminal-export.handler.spec.ts` · Test completing a window and observing later terminal records.
- `apps/tuition/src/tuition/application/queries/terminal-export.handler.ts` · Resume the next export window from a completed checkpoint.
- `apps/tuition/src/tuition/presentation/http/confirmation.controller.ts` · Expose incremental mode alongside the legacy API.
- `apps/tuition/src/tuition/presentation/http/dto/confirmation.dto.ts` · Validate the optional incremental mode.

## docs

- `docs/13-operations-runbook.md` · Document operator credentials, rollout sequencing, replay and retention.
- `docs/architecture-remediation-roadmap.md` · Record the operator authorization decision.
- `docs/diagrams/02-erd.dbml` · Represent the logical notification delivery attempt.
- `docs/diagrams/previews/02-physical-erd.svg` · Regenerate the PostgreSQL schema preview.
- `docs/diagrams/previews/manifest.json` · Refresh generated hashes for the PostgreSQL diagram sources and previews.
- `docs/pass-3-change-index.md` · Index the files and responsibilities changed in Pass 3.
- `docs/pass-3-results.md` · Record the verified behavior, rollout boundaries, and remaining measurements.
- `docs/university-openapi.yaml` · Describe the incremental export and its resume cursor.

## packages

- `packages/contracts/grpc.ts` · Add the typed internal Payment recovery request and response.
- `packages/contracts/proto/ibanking/payment/v1/payment_service.proto` · Define the Payment recovery RPC.
- `packages/contracts/settlement.ts` · Add the incremental terminal page schema alongside the existing schema.
- `packages/runtime/config.ts` · Validate the recovery credential and notification lease duration.
- `packages/runtime/outbox-pruner.ts` · Keep notification continuation records outside the age-only cutoff.

## tests

- `tests/integration/phase3-university-reconciliation.integration.ts` · Verify checkpoint rollback, competing scans, redrive replay and lease fencing in PostgreSQL.
- `tests/integration/phase4-notification-projection.integration.ts` · Verify stale SMTP completion, durable continuation and retention in PostgreSQL.
- `tests/integration/phase5-concurrency-optimization.integration.ts` · Exercise notification concurrency against the updated transaction boundary.
- `tests/support/architecture-baseline.json` · Remove 15 resolved fitness entries.
- `tests/university-fault-injection.test.mjs` · Verify live incremental export, operator authorization, lost callback recovery and owner database invariants.
