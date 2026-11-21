# Settlement and receipt operations

Use the commands from an authenticated deployment shell with access to the owning service. Each command connects to that service's own PostgreSQL database. Supply your platform operator identity and an incident reference as the actor and reason. The deployment shell provides authentication, and the audit row records the supplied actor label. Keep payer details and credentials out of those fields.

## Inspect an incident

```powershell
docker compose exec -T banking node dist/apps/banking/src/ops.js status
docker compose exec -T university node dist/apps/university-tuition/src/ops.js status
```

Each service lists up to 100 stalled work items. Banking also lists overdue holds and recent quarantined evidence metadata. The command is read-only. Work exhaustion logs include the queue, work ID, payment ID, operation and attempts under `work_retry_exhausted`. Banking emits `settlement_evidence_quarantined` when it records a new conflict. Use the platform log collector and a scheduled status check for alert delivery and escalation.

## Recover a stalled operation

Restore the failed dependency, identify the exact work item, then re-drive that ID in its owning service.

```powershell
$workId = 'replace-with-stalled-work-uuid'
$operator = 'replace-with-your-platform-identity'
$reason = 'INC-123 dependency restored'
docker compose exec -T banking node dist/apps/banking/src/ops.js redrive $workId $operator $reason
docker compose exec -T university node dist/apps/university-tuition/src/ops.js redrive $workId $operator $reason
```

The command changes only a stalled item. It records the actor, reason and previous attempt count in `work_redrives` within the same transaction. A duplicate re-drive of work that has already been rescheduled exits with an error. Confirm recovery with status and the payment's authoritative state. An overdue hold stays reserved until Banking verifies a University result. For a stalled receipt, confirm SMTP health before re-drive. An ambiguous prior SMTP acknowledgment can result in another copy of the email.

## Reconcile from University

```powershell
$operator = 'replace-with-your-platform-identity'
docker compose exec -T banking node dist/apps/banking/src/ops.js reconcile $operator
$cursor = 'replace-with-returned-nextCursor'
docker compose exec -T banking node dist/apps/banking/src/ops.js reconcile $operator $cursor
```

Run the second command with each returned cursor until `nextCursor` is null. A new scan includes decisions committed after the previous snapshot began. Each completed page is recorded in `reconciliation_pages`. The `matched` count includes terminal outcomes Banking had already applied. If a command fails partway through, replay the same input cursor. Earlier effects can be matched again without a second capture or release.

Compare that scan with Banking's overdue report. Re-drive a stalled RESOLVE item after connectivity is restored to run ordinary inquiry and closure. Investigate quarantined conflicts and missing Banking payments using the affected payment ID and the University result. The CLI provides no command to manually capture, release, or override evidence.

## Enterprise Kafka, Debezium CDC & MongoDB Read Projection Operations (ADR-0008)

- **Multi-DB Debezium Replication Slot Health**: Monitor all three logical replication slots (`banking_outbox_slot`, `tuition_outbox_slot`, `student_outbox_slot`) via `GET http://debezium-connect:8083/connectors/<name>/status` and PostgreSQL `pg_replication_slots` retained WAL bytes. Confirm `debezium_heartbeat` advances every 10s on low-churn databases (`student-db`, `tuition-db`) so idle WAL never exhausts disk (`max_slot_wal_keep_size`).
- **DLQ Inspection & Poison Isolation**: Inspect `banking.email.dlq.v1` and `banking.projector.dlq.v1`. Correct invalid schemas or transient downstream state, then replay through the audited re-drive CLI; remember quarantined projector records leave a payer's `payer_projection_watermarks` gap open so `/api/v1/payments` safely falls back to `banking-db` (`X-Read-Source: write-fallback`) until repaired.
- **Emergency CQRS Read Fallback Switch**: Set `READ_MODEL_MODE=write` (or rely on automatic circuit-broken `mongo_with_fallback`) to bypass MongoDB immediately if replica-set quorum (`rs0`) is degraded, without restarting settlement or notification workers.
- **Green/Blue MongoDB Projection Rebuild (`ops:rebuild-read-model`)**: Take coordinated snapshots across PostgreSQL service DBs, hydrate into staging collection `payment_history_cases_v2` with Kafka catch-up boundary, assert count/digest/precision (`amountVndStr` & `postedAtIso`) parity against authoritative payment records, atomically swap active collection/view, and reset `payer_projection_watermarks`. Keep financial writes unaffected throughout rebuild.

## Local-Dev Security Baseline vs. Production Boundary (`WS-10` / Decision 4 & Decision 5)

The local Docker Compose stack prioritizes simplicity and full reproducibility with a lightweight security baseline:

| Control                                    | Local Development Baseline (`compose.microservices.yaml`)                                                                                                                                                                            | Required Production Hardening                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Internal gRPC Auth**                     | Shared `INTERNAL_GRPC_TOKEN` + `x-service-id` caller metadata + per-RPC caller allowlist (`ClaimOtpDelivery` restricted to `notification-service`) + 3s default call deadline over `internal: true` Docker bridge (`internal-grpc`). | Envoy/Linkerd/Istio mTLS service mesh with SPIFFE workload identities and automated cert rotation; remove plaintext HTTP/2 gRPC listeners.                        |
| **Gateway Isolation (`:8080` vs `:8081`)** | Public customer SPA/API bound to `127.0.0.1:8080`; internal admin/reconciliation console bound strictly to `127.0.0.1:8081` with `ADMIN_API_TOKEN` + `AdminAuthGuard`.                                                               | Terminate `:8080` behind public TLS/WAF; restrict `:8081` strictly to private VPC / corporate VPN CIDR with OIDC/SSO + RBAC in front of `ADMIN_API_TOKEN`.        |
| **PostgreSQL**                             | Dedicated database roles (`account_user`, `payment_user`, `verification_user`, `ledger_user`, `notification_user`, `reconciliation_user`, `tuition_user`, `student_user`) with separate logical schemas/DBs.                         | Enforce `sslmode=verify-full`, non-owner runtime DB roles (`SELECT/INSERT/UPDATE` only, migrations run under privileged CI role), and secret-manager credentials. |
| **Kafka & MongoDB**                        | Internal `messaging` and `banking-read-data` networks, strict Zod schema validation + DLQ quarantine, PII redaction in notification DLQ payloads.                                                                                    | Enable Kafka SASL_SCRAM + ACLs per service principal, TLS broker listeners, and MongoDB SCRAM-SHA-256 authentication + TLS (`?tls=true&authSource=admin`).        |
| **Auth Rate Limiting**                     | Sliding-window brute-force rate limit (`429 RATE_LIMITED`) on `POST /api/v1/auth/login` in `account-service`.                                                                                                                        | Back rate limits with distributed Redis/edge WAF throttling and account lockout telemetry.                                                                        |
