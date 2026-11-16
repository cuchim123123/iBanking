# 12 — Grading Rubric Traceability and Evidence Checklist

**Source:** `rubric-midterm.pdf` — CS504070 SOA Midterm, HK1 2026–2027, 3 pages. Summaries below preserve the rubric's actual point allocation. This is a planning/evidence checklist, not a prediction of grade.

| No. | Assessed area                                |      Max | Required proof                                                                                                                                                                       | Refs                                 |
| --- | -------------------------------------------- | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| 1   | Business analysis & UML                      |  **1.0** | Correct Use Case Diagram (0.5); correct ERD with entities, fields, keys, relations (0.5).                                                                                            | FR-001..018; diagrams 01–02          |
| 2   | Microservices architecture                   |  **1.5** | Clear architecture diagram (0.5); sensible service decomposition (0.5); communications, data stores, external services and rationale (0.5).                                          | Architecture diagram, ownership/ADR  |
| 3   | REST API design                              |  **1.0** | Full URI+HTTP methods (0.5); request/response models, status codes, validation/errors (0.5).                                                                                         | OpenAPI/HTTP tests                   |
| 4   | Database & data persistence                  |  **1.0** | Correct DB implementation (0.5); constraints/validation/seed/persistence (0.5).                                                                                                      | Migrations, seed, integration tests  |
| 5   | Functional implementation / Payment workflow |  **2.0** | Login/profile/tuition lookup (0.5); initiation/debit/balance and invoice status (0.5); transaction OTP, TTL, single use, email (0.5); debit+PAID+history+confirmation receipt (0.5). | E2E + OTP and payment integration    |
| 6   | Transaction & concurrency                    |  **1.5** | Consistency across related data (0.5); same-wallet overspending prevention (0.5); same-invoice concurrency (0.5).                                                                    | Two real-DB race tests + crash tests |
| 7   | User Interface & integration                 |  **0.5** | Integrated web app for login, lookup, payment, OTP, result/history.                                                                                                                  | Browser E2E / demo                   |
| 8   | Documentation, deployment & demonstration    |  **1.5** | README/setup/run (0.5); integrated deployable system, Compose encouraged (0.5); working demonstration and architecture/API/concurrency explanation (0.5).                            | Docker Compose, README, slides/demo  |
|     | **TOTAL**                                    | **10.0** |                                                                                                                                                                                      |                                      |

## Rubric target-score bands (source page 3)

- **7.0–7.9:** complete basic workflow including OTP/email and history; services communicate; validation/error handling.
- **8.0–8.9:** correct microservices and REST, consistent transactions and demos of **both** concurrency problems.
- **9.0–9.5:** good architecture/code, service and data ownership, API docs, automated tests, convenient deployment and rationale.
- **10.0:** standout and consistent engineering quality, appropriate integration/E2E/concurrency tests, idempotency, API Gateway, logs/tracing, excellent demonstration/defense.

These are **grading expectations**, not explicit commands to use Kafka, CDC, Redis, Saga, Docker Swarm or Kubernetes.

## Hard score caps (source page 3)

| Missing item                                                         | Maximum score |
| -------------------------------------------------------------------- | ------------: |
| No runnable/demoable product                                         |       **4.0** |
| Monolithic-only application with no genuinely communicating services |       **6.5** |
| No implemented OTP verification workflow                             |       **7.0** |
| No transaction/concurrency solution                                  |       **7.5** |
| No Microservices Architecture Diagram                                |       **8.0** |

## Evidence capture matrix

Before demonstration, save a compact evidence package:

- Use Case PNG/SVG + editable `.puml` source.
- ERD PNG/SVG + editable `.dbml` source.
- Architecture PNG/SVG + editable source and service/data ownership explanation.
- Swagger/OpenAPI URL or exported YAML.
- Migration files and seed script for wallets, students, invoices, users.
- Unit/integration/E2E test summary with exact test commands.
- Same-wallet race test transcript with opening balance, winning transaction, final balance and debit count.
- Same-invoice race test transcript with two accounts, winner and losing account unchanged.
- Screenshot/UI demo showing OTP email via Mailpit and receipt email.
- Docker Compose `up` and health checks.
- One-page ADR rationale: how Banking and University enforce local invariants and recover distributed settlement.

## No scoring guarantees

A perfectly formatted rubric checklist is not sufficient: correct implementation and explanation are required. A fancy architecture that fails the two races will underperform a simpler correct design.
