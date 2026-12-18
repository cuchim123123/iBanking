# Pass 6 changed files

## Student Management

- [apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.command.ts](../apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.command.ts) — Uses application-owned profile inputs.
- [apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.handler.spec.ts](../apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.handler.spec.ts) — Verifies post-commit propagation only when profiles change.
- [apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.handler.ts](../apps/student-management/src/students/application/commands/bulk-import-students/bulk-import-students.handler.ts) — Coordinates the import transaction, rich profile updates and post-commit sync.
- [apps/student-management/src/students/application/commands/create-student/create-student.command.ts](../apps/student-management/src/students/application/commands/create-student/create-student.command.ts) — Uses the Student registration input owned by Application.
- [apps/student-management/src/students/application/commands/create-student/create-student.handler.ts](../apps/student-management/src/students/application/commands/create-student/create-student.handler.ts) — Returns an application-owned profile.
- [apps/student-management/src/students/application/commands/update-student/update-student.command.ts](../apps/student-management/src/students/application/commands/update-student/update-student.command.ts) — Uses domain-owned profile fields.
- [apps/student-management/src/students/application/commands/update-student/update-student.handler.ts](../apps/student-management/src/students/application/commands/update-student/update-student.handler.ts) — Returns local profile data and tells the aggregate to update.
- [apps/student-management/src/students/application/ports/dao/student-read.dao.port.ts](../apps/student-management/src/students/application/ports/dao/student-read.dao.port.ts) — Defines read DTO paging and its filters.
- [apps/student-management/src/students/application/ports/external/tuition-snapshot-sync.port.ts](../apps/student-management/src/students/application/ports/external/tuition-snapshot-sync.port.ts) — Uses local profile DTOs at the outbound boundary.
- [apps/student-management/src/students/application/ports/transactions/student.unit-of-work.port.ts](../apps/student-management/src/students/application/ports/transactions/student.unit-of-work.port.ts) — Defines transaction-scoped import operations.
- [apps/student-management/src/students/application/queries/find-student.handler.ts](../apps/student-management/src/students/application/queries/find-student.handler.ts) — Runs the dedicated Student profile query.
- [apps/student-management/src/students/application/queries/list-students.handler.ts](../apps/student-management/src/students/application/queries/list-students.handler.ts) — Runs the dedicated Student directory query.
- `apps/student-management/src/students/application/queries/student-queries.handler.ts` — Removed the combined query handler.
- [apps/student-management/src/students/application/student-profile.ts](../apps/student-management/src/students/application/student-profile.ts) — Defines local profile, registration and import result types.
- [apps/student-management/src/students/domain/entities/student.entity.ts](../apps/student-management/src/students/domain/entities/student.entity.ts) — Owns enrollment values, version validation and update invariants.
- [apps/student-management/src/students/domain/value-objects/student-id.vo.ts](../apps/student-management/src/students/domain/value-objects/student-id.vo.ts) — Normalizes MSSV in the domain without a transport dependency.
- [apps/student-management/src/students/infrastructure/persistence/dao/prisma-student.dao.ts](../apps/student-management/src/students/infrastructure/persistence/dao/prisma-student.dao.ts) — Executes keyset paging and maps rows directly to profile DTOs.
- [apps/student-management/src/students/infrastructure/persistence/transactions/prisma-student.unit-of-work.spec.ts](../apps/student-management/src/students/infrastructure/persistence/transactions/prisma-student.unit-of-work.spec.ts) — Exercises batch locking and raced inserts via the use case.
- [apps/student-management/src/students/infrastructure/persistence/transactions/prisma-student.unit-of-work.ts](../apps/student-management/src/students/infrastructure/persistence/transactions/prisma-student.unit-of-work.ts) — Provides PostgreSQL batch locking and writes within the import transaction.
- [apps/student-management/src/students/presentation/http/dto/student.dto.ts](../apps/student-management/src/students/presentation/http/dto/student.dto.ts) — Validates the optional page size, cursor and source cutoff.
- [apps/student-management/src/students/presentation/http/student-admin.controller.ts](../apps/student-management/src/students/presentation/http/student-admin.controller.ts) — Dispatches to dedicated use cases and preserves legacy list shape.
- [apps/student-management/src/students/presentation/http/student.controller.ts](../apps/student-management/src/students/presentation/http/student.controller.ts) — Exposes partner list and find through dedicated queries.
- [apps/student-management/src/students/students.module.ts](../apps/student-management/src/students/students.module.ts) — Wires Student query handlers to the read adapter.

## Tuition

- [apps/tuition/src/tuition/application/commands/delete-student-obligation/delete-student-obligation.command.ts](../apps/tuition/src/tuition/application/commands/delete-student-obligation/delete-student-obligation.command.ts) — Requires an explicit obligation target.
- [apps/tuition/src/tuition/application/commands/delete-student-obligation/delete-student-obligation.handler.ts](../apps/tuition/src/tuition/application/commands/delete-student-obligation/delete-student-obligation.handler.ts) — Locks the selected debt and checks its version inside the fixture transaction.
- [apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.command.ts](../apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.command.ts) — Requires an exact obligation ID and version.
- [apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.handler.spec.ts](../apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.handler.spec.ts) — Covers fixture authorization, the locked transition and idempotent replay.
- [apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.handler.ts](../apps/tuition/src/tuition/application/commands/mark-student-obligation-paid/mark-student-obligation-paid.handler.ts) — Uses the exact obligation target and applies domain behavior inside the transaction.
- [apps/tuition/src/tuition/application/commands/reconcile-student-snapshots/reconcile-student-snapshots.handler.spec.ts](../apps/tuition/src/tuition/application/commands/reconcile-student-snapshots/reconcile-student-snapshots.handler.spec.ts) — Covers multiple pages, fixed cutoff, interruption and repeated cursor.
- [apps/tuition/src/tuition/application/commands/reconcile-student-snapshots/reconcile-student-snapshots.handler.ts](../apps/tuition/src/tuition/application/commands/reconcile-student-snapshots/reconcile-student-snapshots.handler.ts) — Completes an entire page sweep before reporting success.
- [apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.command.ts](../apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.command.ts) — Distinguishes explicit creation from a versioned revision.
- [apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.handler.spec.ts](../apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.handler.spec.ts) — Covers exact version, stale edit, amount validation and directory failure.
- [apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.handler.ts](../apps/tuition/src/tuition/application/commands/set-student-obligation/set-student-obligation.handler.ts) — Coordinates identity validation and the versioned aggregate write.
- [apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.command.ts](../apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.command.ts) — Takes local snapshot inputs.
- [apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.handler.spec.ts](../apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.handler.spec.ts) — Exercises the narrowed snapshot port.
- [apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.handler.ts](../apps/tuition/src/tuition/application/commands/sync-student-snapshots/sync-student-snapshots.handler.ts) — Applies a push through the dedicated snapshot port.
- [apps/tuition/src/tuition/application/obligation-admin-view.ts](../apps/tuition/src/tuition/application/obligation-admin-view.ts) — Maps a command result to the admin DTO.
- [apps/tuition/src/tuition/application/ports/dao/obligation-admin-read.dao.port.ts](../apps/tuition/src/tuition/application/ports/dao/obligation-admin-read.dao.port.ts) — Defines local admin and durability read results.
- [apps/tuition/src/tuition/application/ports/external/student-directory.port.ts](../apps/tuition/src/tuition/application/ports/external/student-directory.port.ts) — Defines Student lookup and paged reconciliation through an outbound port.
- [apps/tuition/src/tuition/application/ports/transactions/obligation-admin.unit-of-work.port.ts](../apps/tuition/src/tuition/application/ports/transactions/obligation-admin.unit-of-work.port.ts) — Defines exact locked debt operations and separates snapshot writes.
- [apps/tuition/src/tuition/application/queries/inspect-tuition-durability.handler.ts](../apps/tuition/src/tuition/application/queries/inspect-tuition-durability.handler.ts) — Dispatches the durability read through its port.
- [apps/tuition/src/tuition/application/queries/list-admin-obligations.handler.ts](../apps/tuition/src/tuition/application/queries/list-admin-obligations.handler.ts) — Dispatches the University admin list through its port.
- [apps/tuition/src/tuition/application/queries/lookup-obligation.handler.ts](../apps/tuition/src/tuition/application/queries/lookup-obligation.handler.ts) — Handles the lookup by immutable obligation ID.
- `apps/tuition/src/tuition/application/queries/obligation-admin.handler.ts` — Removed the combined admin query handler.
- [apps/tuition/src/tuition/application/queries/tuition-lookup.handler.ts](../apps/tuition/src/tuition/application/queries/tuition-lookup.handler.ts) — Keeps one execute entry point for the MSSV lookup.
- [apps/tuition/src/tuition/application/student-snapshot.ts](../apps/tuition/src/tuition/application/student-snapshot.ts) — Defines local synchronized Student DTOs.
- [apps/tuition/src/tuition/domain/entities/tuition-obligation.entity.ts](../apps/tuition/src/tuition/domain/entities/tuition-obligation.entity.ts) — Combines the payable and version invariant for guarded actions.
- [apps/tuition/src/tuition/domain/value-objects/student-id.vo.ts](../apps/tuition/src/tuition/domain/value-objects/student-id.vo.ts) — Normalizes MSSV in the domain without a transport dependency.
- [apps/tuition/src/tuition/infrastructure/clients/student-directory.client.ts](../apps/tuition/src/tuition/infrastructure/clients/student-directory.client.ts) — Fetches bounded Student pages and validates identity and continuation.
- [apps/tuition/src/tuition/infrastructure/persistence/dao/prisma-obligation-admin.dao.ts](../apps/tuition/src/tuition/infrastructure/persistence/dao/prisma-obligation-admin.dao.ts) — Returns admin read projections directly with deterministic row selection.
- `apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-obligation-admin.unit-of-work.spec.ts` — Moved the versioned snapshot test to the dedicated adapter.
- [apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-obligation-admin.unit-of-work.ts](../apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-obligation-admin.unit-of-work.ts) — Locks the intended obligation and provides scoped financial writes.
- [apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-student-snapshot-sync.spec.ts](../apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-student-snapshot-sync.spec.ts) — Verifies version coalescing, lock order and retry.
- [apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-student-snapshot-sync.ts](../apps/tuition/src/tuition/infrastructure/persistence/transactions/prisma-student-snapshot-sync.ts) — Shares the same PostgreSQL version fence for push and pull.
- [apps/tuition/src/tuition/presentation/http/dto/tuition-admin.dto.ts](../apps/tuition/src/tuition/presentation/http/dto/tuition-admin.dto.ts) — Validates the obligation precondition and amount.
- [apps/tuition/src/tuition/presentation/http/tuition-admin.controller.ts](../apps/tuition/src/tuition/presentation/http/tuition-admin.controller.ts) — Dispatches versioned admin commands and maps stale targets to HTTP 409.
- [apps/tuition/src/tuition/presentation/http/tuition.controller.ts](../apps/tuition/src/tuition/presentation/http/tuition.controller.ts) — Dispatches MSSV and obligation ID to their own query handlers.
- [apps/tuition/src/tuition/tuition.module.ts](../apps/tuition/src/tuition/tuition.module.ts) — Wires the new query handlers, snapshot adapter and ID allocator.

## University console

- [apps/university-web/src/api/university-admin.spec.ts](../apps/university-web/src/api/university-admin.spec.ts) — Updates API client tests for paged listings and explicit selection.
- [apps/university-web/src/api/university-admin.ts](../apps/university-web/src/api/university-admin.ts) — Pages the directory, sends obligation preconditions and surfaces fixture failures.
- [apps/university-web/src/university-admin-app.spec.tsx](../apps/university-web/src/university-admin-app.spec.tsx) — Exercises the console against the paged Student response.
- [apps/university-web/src/university-admin-app.tsx](../apps/university-web/src/university-admin-app.tsx) — Passes the displayed versions and keeps Student and Tuition data distinct.

## Shared contract

- [packages/contracts/student.ts](../packages/contracts/student.ts) — Adds the opt-in page response beside the legacy list.

## Verification

- [tests/support/architecture-baseline.json](../tests/support/architecture-baseline.json) — Removes only resolved architecture violations.
- [tests/university-admin-sync.test.mjs](../tests/university-admin-sync.test.mjs) — Tests HTTP, PostgreSQL, concurrency, replay and a real Chromium console.

## Documentation and handoff

- [PROGRESS.md](../PROGRESS.md) — Records the milestone, verification and review gate.
- [docs/06-api-design.md](../docs/06-api-design.md) — Explains pagination, admin selectors and the University integration boundary.
- [docs/13-operations-runbook.md](../docs/13-operations-runbook.md) — Adds Student catch-up, retry and rollout steps.
- [docs/adr/0008-student-context-and-mongodb-read-projection.md](../docs/adr/0008-student-context-and-mongodb-read-projection.md) — Updates the actual obligation write contract and identity checks.
- [docs/architecture-remediation-roadmap.md](../docs/architecture-remediation-roadmap.md) — Records the compatible upgrade sequence and legacy-retention gate.
- [docs/pass-6-change-index.md](../docs/pass-6-change-index.md) — Lists each Pass 6 change.
- [docs/pass-6-results.md](../docs/pass-6-results.md) — Records checks, rollout limits and remaining work.
- [docs/student-openapi.yaml](../docs/student-openapi.yaml) — Defines legacy listing and opt-in keyset pages, with actual profile and import shapes.
- [docs/university-openapi.yaml](../docs/university-openapi.yaml) — Defines versioned Tuition admin writes and complete reconciliation responses.
