# Architecture and boundaries

[ADR-0006](adr/0006-hold-first-async-university-settlement.md) and [ADR-0008](adr/0008-student-context-and-mongodb-read-projection.md) define the bounded contexts and hold-first enterprise workflow. The baseline implementation isolates two write systems (`Banking` and `University Tuition`), while the approved **Enterprise Scale-Out Architecture** separates **Student Management** into its own bounded context and introduces a **MongoDB Replica Set CQRS Read Projection** fed via Kafka and Debezium CDC across all three write databases. The [architecture diagram](diagrams/03-architecture.mmd) shows the target systems, stores, and messaging topology.

| Bounded Context / Store                     | Authority & Responsibilities                                                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Banking** (`banking-db` PostgreSQL)       | Customer auth/profile, posted and available balances, holds (`INV-001`), OTP (`INV-006`), double-entry journal (`INV-003`), payment saga, receipt delivery  |
| **Tuition Management** (`tuition-db` PG)    | Canonical obligation identity, amount/version, eligibility, bounded cutoffs, `PAID` settlement (`INV-002`), callback/export work, `student_snapshots` cache |
| **Student Management** (`student-db` PG)    | Authoritative student roster (`MSSV`), profile (`fullName`, `faculty`, `program`, `enrollmentStatus`, `version`), Admin/SIS bulk endpoints                  |
| **Consolidated Read Model** (`MongoDB rs0`) | Rebuildable CQRS `payment_history_cases` view consolidating Banking, Tuition, and Student facts via Kafka (`payer_watermarks` verified + PG write fallback) |

**Communication & Isolation Rules:**

- **North-South Edge**: Browser/clients enter through Nginx Edge Gateway (`/api/*`, `/university-admin/*`, `/student-admin/*`, `/mailpit/`, `/`).
- **East-West Financial Settlement (HTTPS)**: Banking submits, revalidates, inquires, and closes against Tuition over authenticated B2B HTTPS; Tuition delivers authenticated callbacks to Banking. Settlement NEVER calls Student Management synchronously—once an obligation exists, `tuition-db` settles independently even if `student-db` is unreachable.
- **Cross-Context Event Synchronization (Debezium CDC + Kafka)**: Each write PostgreSQL DB emits transactional outbox events (`banking.outbox_events`, `tuition.outbox_events`, `student.outbox_events`). Tuition consumes `student.profile.events.v1` into local `student_snapshots` for single-hop lookup; the stateless `history-projector` merges all streams into MongoDB `payment_history_cases`. See [settlement sequence](diagrams/06-payment-sequence.mmd).
