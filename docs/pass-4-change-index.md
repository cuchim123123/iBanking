# Pass 4 file inventory

Paths are relative to the repository root.

## Project records

- `PROGRESS.md` · Record completion, testing and the review checkpoint.
- `README.md` · Update the physical schema table count.

## payment-service

- `apps/payment-service/prisma/schema.prisma` · Map the durable Banking generation.
- `apps/payment-service/src/payment/application/commands/initiate-payment/initiate-payment.handler.ts` · Record the issued OTP generation in the Payment transaction.
- `apps/payment-service/src/payment/application/commands/process-verification-event/process-verification-event.handler.ts` · Treat legacy expiration as observational and apply committed authorization and lockout events.
- `apps/payment-service/src/payment/application/commands/reissue-otp/reissue-otp.handler.ts` · Send the recovery request identity and preserve the newest Banking deadline.
- `apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler.spec.ts` · Verify that an old Banking deadline cannot override the recovery response.
- `apps/payment-service/src/payment/application/commands/verify-otp/verify-otp.handler.ts` · Bind requests to the known generation and honor owner-directed recovery.
- `apps/payment-service/src/payment/application/ports/payment.ports.ts` · Declare the typed verification expiry failure.
- `apps/payment-service/src/payment/domain/payment.entity.ts` · Keep the latest issued generation and its deadline in the aggregate.
- `apps/payment-service/src/payment/infrastructure/clients/grpc-verification-client.adapter.ts` · Translate the owner expiry error at the transport boundary.
- `apps/payment-service/src/payment/infrastructure/persistence/migrations/0007_payment_otp_generation.sql` · Expand Payment persistence with the optional issued generation.
- `apps/payment-service/src/payment/infrastructure/persistence/postgres-payment.repository.ts` · Persist and restore Payment’s generation with optimistic concurrency.
- `apps/payment-service/src/payment/presentation/messaging/verification-event.consumer.spec.ts` · Check reordered legacy expiration and committed event handling.

## verification-service

- `apps/verification-service/prisma/schema.prisma` · Model the challenge head and generation-bound evidence.
- `apps/verification-service/src/verification/application/commands/claim-otp-delivery.handler.spec.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/claim-otp-delivery.handler.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/claim-otp-delivery/claim-otp-delivery.command.ts` · Define a typed claim and return plaintext only for a successful claim.
- `apps/verification-service/src/verification/application/commands/claim-otp-delivery/claim-otp-delivery.handler.spec.ts` · Check successful, occupied, expired and superseded claims.
- `apps/verification-service/src/verification/application/commands/claim-otp-delivery/claim-otp-delivery.handler.ts` · Claim and decrypt only the current, eligible challenge.
- `apps/verification-service/src/verification/application/commands/create-challenge.handler.spec.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/create-challenge.handler.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/create-challenge/create-challenge.command.ts` · Define the initial issuance input.
- `apps/verification-service/src/verification/application/commands/create-challenge/create-challenge.handler.spec.ts` · Verify replay, durable generation advance, and failure behavior.
- `apps/verification-service/src/verification/application/commands/create-challenge/create-challenge.handler.ts` · Dispatch initial issuance through the shared application workflow.
- `apps/verification-service/src/verification/application/commands/reissue-challenge/reissue-challenge.command.ts` · Carry the reissue key and legacy eligibility cutoff.
- `apps/verification-service/src/verification/application/commands/reissue-challenge/reissue-challenge.handler.ts` · Dispatch explicit replacement through the shared application workflow.
- `apps/verification-service/src/verification/application/commands/shared/otp-challenge-issuance.ts` · Coordinate generation admission, Redis reservation, and the transactional email outbox.
- `apps/verification-service/src/verification/application/commands/verify-challenge.handler.spec.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/verify-challenge.handler.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/application/commands/verify-challenge/verify-challenge.command.ts` · Define verification input, generation and typed outcome.
- `apps/verification-service/src/verification/application/commands/verify-challenge/verify-challenge.handler.spec.ts` · Check exact durable replay identity and safe cleanup.
- `apps/verification-service/src/verification/application/commands/verify-challenge/verify-challenge.handler.ts` · Validate the current challenge and commit matching evidence with its outbox event.
- `apps/verification-service/src/verification/application/ports/otp-challenge-head.port.ts` · Define the scoped durable generation repository.
- `apps/verification-service/src/verification/application/ports/otp-challenge-store.port.ts` · Expose conditional cache reservations and exact cleanup identity.
- `apps/verification-service/src/verification/application/ports/otp-cryptography.port.ts` · Define entropy, fingerprint and envelope operations.
- `apps/verification-service/src/verification/application/ports/otp-verification-evidence.port.ts` · Model generation-bound verification proof and lockout evidence.
- `apps/verification-service/src/verification/application/ports/verification-unit-of-work.port.ts` · Define the payment-scoped transaction and its clock and repositories.
- `apps/verification-service/src/verification/domain/entities/otp-challenge.entity.spec.ts` · Exercise domain transitions with explicit time and match inputs.
- `apps/verification-service/src/verification/domain/entities/otp-challenge.entity.ts` · Own the lifetime bound and keep model inputs deterministic.
- `apps/verification-service/src/verification/domain/policies/otp-fingerprint.policy.ts` · Remove the superseded flat or framework-coupled file.
- `apps/verification-service/src/verification/infrastructure/crypto/node-otp-cryptography.adapter.ts` · Implement entropy, timing-safe comparison, and OTP envelopes.
- `apps/verification-service/src/verification/infrastructure/persistence/migrations/0006_bind_otp_verification_challenge.sql` · Expand verification evidence with optional challenge identity.
- `apps/verification-service/src/verification/infrastructure/persistence/migrations/0007_otp_challenge_heads.sql` · Add the durable generation table and seed known legacy issuance identities.
- `apps/verification-service/src/verification/infrastructure/persistence/postgres-otp-challenge-head.repository.ts` · Load and advance the durable generation within a transaction.
- `apps/verification-service/src/verification/infrastructure/persistence/postgres-otp-outbox.adapter.ts` · Publish the canonical v1 lockout reason.
- `apps/verification-service/src/verification/infrastructure/persistence/postgres-verification-evidence.repository.ts` · Store exact proof identity and preserve known legacy results.
- `apps/verification-service/src/verification/infrastructure/persistence/postgres-verification.unit-of-work.ts` · Acquire the per-payment advisory lock and sample the PostgreSQL clock.
- `apps/verification-service/src/verification/infrastructure/redis/redis-otp-challenge.adapter.ts` · Fence active cache changes and wrong-code replay by challenge.
- `apps/verification-service/src/verification/presentation/grpc/verification-grpc.controller.spec.ts` · Verify transport mapping and failure behavior against the command ports.
- `apps/verification-service/src/verification/presentation/grpc/verification-grpc.controller.ts` · Map paired commands and their outcomes to additive gRPC fields.
- `apps/verification-service/src/verification/verification.module.ts` · Compose the issuance, reissue, claim and verification use cases.
- `apps/verification-service/test/otp-harness.ts` · Provide transaction-scoped test doubles for Verification specs.

## docs

- `docs/02-business-rules-and-open-decisions.md` · Record the approved Redis-loss policy.
- `docs/08-otp-and-reliability.md` · Document the durable generation and recovery behavior.
- `docs/adr/0012-otp-generation-and-cache-loss.md` · Record the approved policy, ownership, and rollout order.
- `docs/architecture-remediation-roadmap.md` · Mark the Redis-loss decision as approved and link its ADR.
- `docs/diagrams/02-erd.dbml` · Model the Verification head, bound evidence and Banking generation.
- `docs/diagrams/erd-views.json` · Place the generation table in the Banking and physical views.
- `docs/diagrams/previews/02-banking-erd.svg` · Regenerate the schema preview.
- `docs/diagrams/previews/02-cross-context-erd.svg` · Regenerate the schema preview.
- `docs/diagrams/previews/02-physical-erd.svg` · Regenerate the schema preview.
- `docs/diagrams/previews/manifest.json` · Refresh diagram source and preview hashes.
- `docs/pass-4-change-index.md` · Index all Pass 4 changes.
- `docs/pass-4-results.md` · Record the test evidence, rollout constraints and remaining measurements.

## packages

- `packages/contracts/events.ts` · Normalize historical OTP failure reason spellings while preserving v1.
- `packages/contracts/grpc.ts` · Add typed generation, request identity and recovery fields.
- `packages/contracts/proto/ibanking/verification/v1/verification_service.proto` · Expand the Verification wire envelope compatibly.

## tests

- `tests/integration/phase1-db-integrity.integration.ts` · Run the revised Verification command composition on real PostgreSQL and Redis.
- `tests/integration/phase5-concurrency-optimization.integration.ts` · Check exclusive leases, receipt processing and owner-clock expiry.
- `tests/integration/phase6-redis-otp-resilience.integration.ts` · Verify both generation race orders, cache loss, committed replay and real evidence.
- `tests/support/architecture-baseline.json` · Remove resolved entries while preserving the fitness rules.
