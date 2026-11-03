# Implementation Progress

**Current phase:** Phase 1 final design review, 2026-11-04.

The owner approved two independently deployed systems, one simulated bank, durable University operation results and exceptional pending debits with linked full reversals. ADR-0005 supersedes D-03/D-14 and ADR-0003 records revised D-04.

The revised architecture, ERD, state and sequence diagrams, Banking and University OpenAPI, persistence rules, failure matrix and phase plan are ready for review. Phase 2 follows the Phase 1 review gate.

## Task log

### 2026-11-03 — Phase 0 repository baseline

- Reviewed the assignment transcription, SRS, business rules, architecture, engineering standards, API, data, OTP, diagrams, tests, implementation plan, rubric and proposed ADRs.
- Moved the specification pack into root docs/ to match README and AGENTS paths. Refined docs/decision-review.md and updated PROGRESS.md.
- Verified the documentation baseline with git -c core.whitespace=-blank-at-eol diff --cached --check (preserving Markdown hard breaks) and a README local-link check before committing.
- Pending D-01, D-02, D-03, D-04, D-09 and D-14. After approval, record ADRs and prepare editable diagrams and OpenAPI before scaffolding.


### 2026-11-03 — Phase 0 approvals and Phase 1 design

- Requirements and evidence: FR-001–FR-018, INV-001–INV-008, DEL-01–DEL-03, TC-CON-01 and TC-CON-02.
- Files: AGENTS.md, README.md, PROGRESS.md, design and test Markdown, accepted ADRs 0001–0004, docs/diagrams and docs/openapi.yaml.
- Design choices: same-database read DAOs, lock-preserving savepoint on definitive rejection, HTTP receipt relay with durable deduplication, and payment status lookup for OTP delivery and ambiguous settlement.
- Verification passed: 33 local Markdown links and eight OpenAPI operations; npx --yes @redocly/cli lint docs/openapi.yaml --extends minimal; npx --yes --package=@dbml/cli dbml2sql docs/diagrams/02-erd.dbml --postgres -o <temp SQL>; java -jar <PlantUML 1.2024.8> -checkonly docs/diagrams/01-use-case.puml; mmdc -p <Chromium config> -i <diagram> -o <temp SVG> for all four Mermaid sources; git -c core.whitespace=-blank-at-eol diff --check. Application lint, typecheck and tests are unavailable at this documentation milestone.
- Git: Phase 1 changes are local for review. Next action: owner reviews the design sources before scaffolding.

### 2026-11-03 — Optional persistence proposal

- Added docs/proposal-history-projection-and-cache.md to evaluate Kafka-backed MongoDB history and Redis student metadata caching. ADRs and architecture remain at the approved baseline.
- Recommendation: keep authoritative PostgreSQL reads and defer both additions pending measured need. If a projection is approved, use Kafka and shadow MongoDB first. Consider Redis independently for Academic Directory display metadata.
- Verification: git -c core.whitespace=-blank-at-eol diff --check and an explicit whitespace check on the new proposal. Documentation only.
- Next action: owner reviews the recommendation and decides whether to keep the baseline or authorize a bounded pilot.

### Distributed financial transactions design review

- Added docs/proposal-distributed-financial-transactions.md. Compared orchestrated and choreographed Saga, TCC, database 2PC and a banking-pivot hybrid.
- Proposed orchestrated TCC for independent Banking, Billing and Payment databases. Approval pending for D-03, D-14 and revised D-04 timing, plus pending-state visibility and participant reservation contracts.
- Traced FR-001–018 and DEL-01–08 and documented reconciliation and the two mandatory race tests.
- Verification passed. Rendered all four Mermaid blocks with mmdc -p <Chromium config> -i <diagram> -o <temp SVG>, checked proposal whitespace and ran git -c core.whitespace=-blank-at-eol diff --check. Runtime tests are pending implementation.
- Next action is owner review. After approval, update the affected ADRs, ERD and API contracts for design review before implementation.

### External Banking and University Tuition integration proposal

- Added docs/proposal-external-bank-tuition-integration.md with independent ownership, a Banking workflow and invoice guard, University confirmation and inquiry, recovery, reversal and assignment traceability.
- Proposed revising D-03, D-14 and D-04. Pending approval of the University operation contract, visible pending debits, full reversals and escalation policy.
- Both Mermaid blocks rendered via mmdc with Chromium. Proposal whitespace and git -c core.whitespace=-blank-at-eol diff --check passed. Runtime verification belongs to implementation.
- Next action is owner review before revising accepted ADRs, diagrams, API and implementation plan.


### 2026-11-04 — Accepted two-system design and final consistency review

- Updated ADRs 0001–0005, the decision register, SRS, architecture, CQRS, API, persistence, OTP, diagrams, testing, rubric and phase plan. Added University OpenAPI.
- Completion review found no contradiction under the approved pending-debit policy. SUCCEEDED requires matching durable University acceptance and Banking's committed success/history. FAILED implies no debit. REVERSED requires a linked committed credit. A timeout or missing inquiry result preserves pending status and the guard.
- Prolonged University outage, inconsistent external evidence and exhausted reversal retries can leave visible pending work. Escalate and reconcile without guessing the result. Retry budgets and escalation timing are deployment settings. Prove recovery and both races against real PostgreSQL in Phase 6.
- Verification passed: Redocly lint for both OpenAPI contracts, DBML PostgreSQL export, PlantUML syntax check, four Mermaid renders, local Markdown links and git diff whitespace check with Markdown hard breaks enabled. Application checks await implementation.
- Next action: review the Phase 1 package before scaffolding. Changes are local for review.
