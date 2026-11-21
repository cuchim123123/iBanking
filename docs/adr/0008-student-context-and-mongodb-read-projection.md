# ADR-0008 — Student Management bounded context separation and consolidated MongoDB CQRS read projection

**Status:** Proposed Enterprise Architecture Decision (Pending Implementation Sign-off).  
**Scope:** Enterprise scale-out target replacing single-context PostgreSQL projection assumptions in [ADR-0002](0002-code-level-cqrs.md) and [ADR-0006](0006-hold-first-async-university-settlement.md), and extracting Student Management from University Tuition ownership defined in [ADR-0005](0005-external-banking-tuition-settlement.md) and [ADR-0006](0006-hold-first-async-university-settlement.md).  
**Financial invariants preserved:** `INV-001` through `INV-008` remain enforced in PostgreSQL within owning transactional databases.

---

## Context and Triggers for Re-Evaluation

Under the Phase 1–8 / Pass 1–3 implementation baseline, the platform operates two write bounded contexts (**Banking** in `banking-db` and **University Tuition** in `university-db`) plus a single-context PostgreSQL read model (`banking-read-db`) hydrated via Debezium CDC from `banking-db.outbox_events` alone. In that earlier baseline:

1. Student records (`students` table and Admin CRUD) lived inside `university-db`, coupled to `obligations.mssv` via a local SQL foreign key.
2. Public history returned a narrow Banking-only relational row (`paymentId`, `invoiceId`, `amountVnd`, `postedAt`), so a second PostgreSQL read database outperformed MongoDB on simplicity, type parity, and operational overhead.

Enterprise-scale growth introduces two structural requirements that invalidate those earlier assumptions:

1. **Independent Student Roster & SIS Workload Scaling**: Student admissions, bulk SIS synchronization, demographic/faculty updates, and portal lookups exhibit high read/write churn unrelated to financial settlement cutoff locking. Isolating Student Management protects tuition settlement transactions and replication slots from roster write spikes and reduces PII blast radius.
2. **Unified Cross-Context Payment History & Case View**: Payers and operations require a rich, queryable payment history and timeline consolidating facts owned across three separate databases — **Banking** (payments, holds, balanced journal ID, OTP/receipt email delivery), **Tuition Management** (obligation version/semester, `PAID` settlement reference, terminal decision timestamp), and **Student Management** (beneficiary MSSV, immutable legal name snapshot at settlement plus latest student profile/faculty/enrollment status).

---

## Decision 1 — Separate Student Management Bounded Context and PostgreSQL Write Database

Split the current `university` boundary into two autonomous bounded contexts, each with its own NestJS application and isolated PostgreSQL database (`wal_level=logical` enabled):

1. **Student Management (`apps/student-management` -> `student-db`)**:
   - **Owns**: Canonical `Student` aggregate (`mssv` PK, `fullName`, `email`, `faculty`, `program`, `enrollmentStatus`, monotonic integer `version`, timestamps), Admin & SIS Bulk Import APIs (`docs/student-openapi.yaml`), internal lookup API (`GET /v1/students/{mssv}`), and Debezium transactional outbox (`student.outbox_events` -> Kafka `student.profile.events.v1` compacted/retained by key `mssv`).
2. **Tuition Management (`apps/university-tuition` / `tuition` -> `tuition-db`, evolved from `university-db`)**:
   - **Owns**: Canonical `Obligation` (`mssv` indexed scalar without any cross-DB SQL foreign key), `ConfirmationOperation`, `Settlement` (`INV-002`), `Work`/`WorkRedrive`, and Debezium transactional outbox (`tuition.outbox_events` -> Kafka `tuition.obligation.events.v1` keyed by `obligationId`).
   - **Maintains**: Local read-only **`student_snapshots`** table synchronized asynchronously from `student.profile.events.v1` (`mssv`, `fullName`, `enrollmentStatus`, `studentVersion`, `updatedAt`).

### Mandatory Financial Boundary & Availability Safeguards

- **Zero Runtime Settlement Dependency on Student Management**: `SubmitConfirmation`, `DecideConfirmation`, `CloseConfirmation`, `Callback`, and Banking `FinalizePayment` MUST depend solely on `tuition-db` and `banking-db`. Even a prolonged `student-db` outage must never block held payment resolution or violate `INV-002`.
- **Single-Hop Tuition Lookup (`GET /v1/students/{mssv}/tuition`)**: Tuition serves student lookup locally by joining `obligations` with `tuition.student_snapshots` (no synchronous Banking → Tuition → Student call chain on normal checkout). Only Admin obligation creation (`PUT /v1/admin/obligations/{mssv}`) validates existence synchronously against `Student Management` (with snapshot fallback) before issuing an obligation.
- **Independent WAL Replication Slots & Heartbeats**: `debezium-connect` manages dedicated connectors (`banking-outbox-connector`, `tuition-outbox-connector`, `student-outbox-connector`), each with its own `heartbeat.action.query` and `max_slot_wal_keep_size` guard so idle databases never cause unbounded WAL accumulation.

---

## Decision 2 — Consolidated MongoDB Replica Set (`rs0`) CQRS Read Projection

Reverse the prior single-context `banking-read-db` decision and adopt a **MongoDB Replica Set (`rs0`, `banking-read-mongo`)** as the dedicated CQRS Query Store for **Payment History** and **Payment Case Timelines**, fed asynchronously via Kafka by a stateless **Consolidated History Projector (`read-projector`)** consuming topics across all three bounded contexts:

- `banking.payment.events.v1` (partition key: `payerId`, carries `payerSeq`)
- `banking.customer.events.v1` (partition key: `customerId`)
- `banking.email.events.v1` (partition key: `payerId`)
- `tuition.obligation.events.v1` (partition key: `obligationId`)
- `student.profile.events.v1` (partition key: `mssv`, `cleanup.policy=compact,delete`)

### Why MongoDB Now Supersedes PostgreSQL for the Read Projection

| Criterion                              | Normalized PostgreSQL Read DB (`banking-read-db`)                        | Consolidated MongoDB Replica Set (`banking-read-mongo`)                        |
| -------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Cross-context read join                | Requires 3–4 table `LEFT JOIN` + nullable foreign refs across contexts   | Single document read in `payment_history_cases` with zero joins                |
| Out-of-order 3-topic event convergence | Fragile FKs or sparse partial rows needing wide `ALTER TABLE` updates    | Partial merge upsert with independent per-source `_sources.<ctx>Version` gates |
| Embedded variable timelines            | Separate child table + aggregation per query                             | Embedded bounded `timeline[]` array deduplicated by `eventId`                  |
| Search / filter extensibility          | New student/semester attributes require coordinated DDL across read tier | Additive subdocument fields (`student.faculty`, `tuition.term`) without locks  |

### Mandatory MongoDB Correctness & Precision Rules

1. **Replica Set Topology (`rs0`)**: Local Docker Compose uses a 1-node initialized `rs0` replica set; production uses a 3-member replica set with `readConcern: "majority"` and `writeConcern: { w: "majority", j: true }` so multi-document transactions (`processed_events` inbox + `payment_history_cases` + `payer_projection_watermarks` + `student_snapshots` / `tuition_snapshots`) commit atomically.
2. **Exact VND Integer & String Preservation**: PostgreSQL `BIGINT` (`<= 9,223,372,036,854,775,807`) MUST NEVER pass through IEEE-754 floats. Store both BSON `Int64` (`Long`) (`amountVnd`) and canonical decimal string (`amountVndStr`) in MongoDB, deserializing via `BigInt`.
3. **Exact Microsecond Cursor Parity**: Standard BSON `Date` has millisecond resolution only. Store `postedAtIso` as a fixed 27-character zero-padded UTC ISO-8601 microsecond string (`YYYY-MM-DDTHH:mm:ss.uuuuuuZ`) sourced from PostgreSQL, indexed alongside `_id` (`{ payerId: 1, isPosted: 1, postedAtIso: -1, _id: -1 }`), preserving 100% keyset pagination parity with `banking-db` fallback.
4. **Historical Snapshot vs. Live Student Profile Split**: Every `payment_history_cases` document distinguishes `student.beneficiaryNameAtPayment` (frozen at capture for legal/audit integrity and never overwritten) from `student.currentFullName` / `faculty` / `enrollmentStatus` (updated asynchronously via `student.profile.events.v1` only when profile fields change).
5. **Read-Your-Writes Watermark & Primary Fallback (`PaymentHistoryReadPort`)**:
   - Customer **balances**, **active holds**, and **live payment verification status** ALWAYS read authoritative `banking-db`.
   - `GET /api/v1/payments` checks Banking `payer_watermarks.last_seq` against Mongo `payer_projection_watermarks.contiguousSeq`. When covered and healthy (`X-Read-Source: mongo-read`), serve enriched cases from MongoDB. During lag, outage, or rebuild (`X-Read-Source: write-fallback`), serve authoritative financial rows directly from `banking-db` without failing on Student or Tuition lag.

---

## Consequences and Migration Safety

- **Zero-Downtime Phased Cutover**: Extract `Student Management` using expand/backfill/dual-read/cutover before dropping `university.obligations -> students` SQL FK; introduce `MongoPaymentHistoryAdapter` alongside `PostgresReadHistoryAdapter` under `READ_MODEL_MODE` shadow comparison (`write | shadow | pg_fallback | mongo_with_fallback`) before retiring `banking-read-db`.
- **Reversibility**: Application `PaymentHistoryReadPort` and `StudentDirectoryPort` decouple callers cleanly behind Hexagonal interfaces, keeping fallback or projection rebuild non-disruptive to live money movement.

---

## Amendment (`WS-9` / Architectural Decision 3): Banking-Only MongoDB Projection & REST-Only University

Following production audit review (`Decision 3`), University (`tuition` and `student-management`) remains a lightweight external REST-only system with zero Kafka, Debezium, or MongoDB projection dependencies. Consequently, `history-projection-service` subscribes strictly to Banking-owned Kafka topics (`banking.payment.events.v1`, `banking.customer.events.v1`, `banking.account.events.v1`, `banking.email.events.v1`), persists `studentId`, `studentName`, and `amountVnd` payment-time snapshots from `banking.payment.initiated.v1`, and drives `payer_projection_watermarks.maxContiguousSeq` strictly from `banking.payment.*` events.
