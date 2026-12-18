# iBanking Operations & Reconciliation Runbook

## Stalled Saga & Reconciliation Status

Query the internal Reconciliation API on `127.0.0.1:8081` with `ADMIN_API_TOKEN`:

```powershell
curl.exe -H "Authorization: Bearer $env:ADMIN_API_TOKEN" http://127.0.0.1:8081/api/v1/reconciliation/status
```

Returns the open discrepancy and quarantine counts with reconciliation audit state. List discrepancies through `GET /api/v1/reconciliation/discrepancies`. The scheduled terminal export persists its cursor in `reconciliation_cursors`.

## Work & Discrepancy Resolution

Manual redrives (`POST /api/v1/reconciliation/redrive`) and discrepancy resolutions (`POST /api/v1/reconciliation/discrepancies/:id/resolve`) require explicit operator identity (`actor`) and reason, and record permanent audit trails in `reconciliation_db.work_redrives`.

For Payment outcome redrive use `POST /api/v1/reconciliation/redrive/payment` through the admin gateway. Supply the existing admin bearer credential and the separate `X-Operator-Token` configured as `RECONCILIATION_OPERATOR_TOKEN`. The request includes UUID `requestId` and `paymentId`, the operator label `actor`, and a reason. Reuse the request ID after a lost response. Payment inquires with University and applies only bound evidence. A live worker lease leaves the request busy. Configuration with the same credential for both roles disables execution.

### Pass 3 rollout and recovery records

Deploy the compatible University export and Payment recovery RPC before starting updated Reconciliation workers. The scheduled worker uses the new bank-scoped checkpoint and safely scans existing results once. Existing University export consumers can keep using the legacy response and `nextCursor`.

Stop old Notification writers before applying the additive migration and starting the updated writers. The new workers retain the existing job and retry message formats and consumer groups. Old writers do not enforce the new lease generation. Retain Kafka topics, committed consumer positions, and unpublished CDC work during the transition. A rolled-back consumer is unsafe if it can process work with a new-format lease.

Notification commits the delivery record and its retry or DLQ entry together before acknowledging Kafka. The time-based Notification pruner preserves these continuation rows because elapsed time cannot prove publication. Monitor row and storage growth. Confirm the actual connector checkpoint, broker retention, and replay requirements before authorizing cleanup. Retry payloads contain the original recipient and require the same access controls as other notification records. A crash or ambiguous response at the SMTP boundary can still result in multiple physical emails.

The original Reconciliation and Durability Lab redrive requests record audit intent and report `rescheduled: false`. They do not replace the owning worker's claim or reset its retry budget. Orphan-hold audits are observational. An `autoRelease: true` request is rejected. The Bank retains held funds until Payment applies matching terminal University evidence. Before upgrade, identify in-flight legacy capture/release steps with incomplete evidence. Drain them safely under the prior protocol or reconcile against University and participant records under operator control. Do not edit their rows to fabricate proof or clear leases.

## Disposable fixture administration

Hard delete, bulk clear, direct balance edit, and manual PAID are fixture operations. They require `FIXTURE_ADMIN_ENABLED=true` in the relevant nonproduction service and a persistent database opt-in. Only set that opt-in on a disposable database owned by the isolated fixture deployment. Quiesce external writers and workers before resetting fixtures.

For a verified disposable database named `pass1_fixture_db`, its owner can run `ALTER DATABASE pass1_fixture_db SET ibanking.fixture_admin_enabled = 'on'`. A session-level `SET` does not qualify. Account records with financial history and Tuition obligations with admitted operations or paid evidence remain protected. Use a new disposable Compose project to rebuild a fixture that already has protected history. Existing production and shared environments leave both settings disabled.

For a local upgrade or restart, stop the Compose project and retain its database containers. Tuition and Student PostgreSQL use anonymous volumes in the local profile. Removing the containers with `down` prevents the next fresh `up` from reattaching those volumes automatically. See the [Docker Compose volume behavior](https://docs.docker.com/reference/cli/docker/compose/down/) and the [release review](pass-7-results.md).

## Manual Tuition Terminal Reconciliation

```powershell
curl.exe -X POST -H "Authorization: Bearer $env:ADMIN_API_TOKEN" -H "Content-Type: application/json" `
  -d '{"actor":"operator"}' `
  http://127.0.0.1:8081/api/v1/reconciliation/terminals
```

Manual scans audit the observed evidence and return a cursor for the next page. The scheduled worker can request Payment recovery and keeps a separate bank-scoped checkpoint in `reconciliation_db.reconciliation_cursors`. It commits each page, quarantine records, and the checkpoint in one transaction. Payment independently inquires with University before applying matching terminal evidence through the existing saga. Reconciliation checks completed effects through Account and Ledger.

## Student snapshot catch-up

Use the University console's **Reconcile snapshots** action or call the authenticated Tuition admin reconciliation endpoint. Tuition requests bounded pages from Student Management, ordered by immutable MSSV. PostgreSQL merges each page locally and only advances a snapshot to a higher source version. A complete run reports fetched, applied and stale-skipped counts.

If a page fails, check Student availability and the Tuition logs, then retry the sweep. Earlier pages may already be committed. Replaying them is safe and a failed periodic sweep leaves its last successful watermark unchanged. The periodic sweep uses a one-minute overlap based on Tuition's clock. A full manual run is the recovery path for a missed window.

Deploy paginated Student Management before the Tuition reconciliation worker and University console. Reload the console after deploying the Tuition admin write contract to pick up obligation ID and version preconditions. Refresh the selected row after `409 OBLIGATION_CHANGED` before deciding whether to retry.

## MongoDB Projection Rebuild (`ops:rebuild-read-model`)

1. Put all History Projection replicas in `READ_MODEL_MODE=write` and confirm that projector consumers from the previous deployment have stopped. HTTP status and core history use Payment PostgreSQL in this mode. Profile search can report temporary unavailability.
2. Run `pnpm build:services` and `pnpm ops:rebuild-read-model` from the authorized rebuild runner with `READ_MODEL_MODE=write`. It uses read access to `ACCOUNT_DATABASE_URL`, `PAYMENT_DATABASE_URL`, `LEDGER_DATABASE_URL`, and `NOTIFICATION_DATABASE_URL`, and write access to the existing MongoDB read model. The Payment snapshot reads payments, watermarks, and the retained outbox in a single repeatable-read transaction. MongoDB replaces the projected payment, customer, inbox, and watermark records in one transaction and advances the generation.
3. Restore `READ_MODEL_MODE=read_with_watermark_fallback` using the existing Kafka consumer group and retained offsets. Check that the payer watermark catches up and that PostgreSQL and the projection agree for a settled payment. Reads use PostgreSQL while the projection catches up. Preserve provider channels and financial writes during the procedure.

## Local-Dev Security Baseline vs. Production Boundary (`WS-10` / Decision 4 & Decision 5)

The local Docker Compose stack prioritizes simplicity and full reproducibility with a lightweight security baseline:

| Control                                         | Local Development Baseline (`compose.microservices.yaml`)                                                                                                                                                                                                                                                                                                       | Required Production Hardening                                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Internal gRPC Auth**                          | Shared `INTERNAL_GRPC_TOKEN` + `x-service-id` caller metadata + per-RPC caller allowlist (`ClaimOtpDelivery` restricted to `notification-service`) + 3s default call deadline over `internal: true` Docker bridge (`internal-grpc`).                                                                                                                            | Envoy/Linkerd/Istio mTLS service mesh with SPIFFE workload identities and automated cert rotation; remove plaintext HTTP/2 gRPC listeners.                        |
| **Gateway Isolation (`:8080` vs `:8081`)**      | Public customer SPA/API bound to `127.0.0.1:8080`; internal admin/reconciliation console bound strictly to `127.0.0.1:8081` with `ADMIN_API_TOKEN` + `AdminAuthGuard`.                                                                                                                                                                                          | Terminate `:8080` behind public TLS/WAF; restrict `:8081` strictly to private VPC / corporate VPN CIDR with OIDC/SSO + RBAC in front of `ADMIN_API_TOKEN`.        |
| **Partner Webhook Gateway (`partner-gateway`)** | Dedicated internal `nginx:1.27-alpine` instance (`partner-ingress` -> `partner-backend`, no host port) exposing only `POST /internal/v1/university/tuition-outcomes` with Bearer auth, JSON check, `429` rate limit, private CIDR allowlist, and `tuition` network isolation (`tuition-egress` preserves Banking -> University outbound `http://tuition:3102`). | Terminate mutual TLS (mTLS) + partner IP allowlisting at external B2B ingress with per-partner rotating credentials and WAF inspection.                           |
| **PostgreSQL**                                  | Dedicated database roles (`account_user`, `payment_user`, `verification_user`, `ledger_user`, `notification_user`, `reconciliation_user`, `tuition_user`, `student_user`) with separate logical schemas/DBs.                                                                                                                                                    | Enforce `sslmode=verify-full`, non-owner runtime DB roles (`SELECT/INSERT/UPDATE` only, migrations run under privileged CI role), and secret-manager credentials. |
| **Kafka & MongoDB**                             | Internal `messaging` and `banking-read-data` networks, strict Zod schema validation + DLQ quarantine, PII redaction in notification DLQ payloads.                                                                                                                                                                                                               | Enable Kafka SASL_SCRAM + ACLs per service principal, TLS broker listeners, and MongoDB SCRAM-SHA-256 authentication + TLS (`?tls=true&authSource=admin`).        |
| **Auth & OTP Rate Limiting**                    | Redis-backed sliding-window limits (`ratelimit:login:*` on `POST /api/v1/auth/login` with bounded local mirror; `ratelimit:otp:*` in `payment-service` hydrated from `payment_db.otp_issuances`), failing closed (`503 DEPENDENCY_UNAVAILABLE`) if Redis is unavailable/OOM.                                                                                    | Back with edge WAF throttling, per-subnet quotas, and SIEM brute-force alerts.                                                                                    |
| **Redis Cache (`banking-cache`, 7.4-alpine)**   | Ephemeral in-memory store (`save ""`, `appendonly no`, `maxmemory 128mb`, `maxmemory-policy noeviction`), `user default off` + least-privilege per-service ACLs (`verification_svc`, `payment_svc`, `account_svc`, `durability_reader`), loopbacked `127.0.0.1:6379` for dev/tests.                                                                             | Enforce TLS encryption in transit, private VPC security groups (remove host port exposure), managed Sentinel/Cluster failover, and secret rotation.               |
