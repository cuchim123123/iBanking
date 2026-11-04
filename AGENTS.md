# AI Agent Working Agreement — iBanking Tuition Payment

You are working on a graded SOA microservices project. **Read `README.md`, then all files in `docs/` before editing code.** `AGENTS.md` and the user's explicitly stated engineering standards are mandatory. Requirements, decisions and data ownership must remain consistent with the source assignment and rubric.

## 0. First action in a repository

1. Inspect repository tree, package manager, existing tasks, tests, `git status`, uncommitted changes and architecture files. Never overwrite unrelated existing work.
2. Read `README.md`, `docs/00-source-analysis.md`, `docs/01-srs.md`, `docs/02-business-rules-and-open-decisions.md`, `docs/03-architecture-and-boundaries.md`, `docs/05-engineering-standards.md` and `PROGRESS.md`.
3. Output brief analysis: current state, next milestone, missing decisions, risks, exact proposed file changes and tests.
4. Ask questions **only when a material business/architecture decision is not settled**, gathering blocking questions together. Do not ask the user to reconfirm explicit preferences; do not choose an architecture silently in a way that affects money consistency.
5. If questions are unanswered, make progress on **unblocked documentation/scaffolding**, not on the blocked financial core. Do not guess.

## 1. Required implementation choices

- **DDD:** bounded contexts, pure domain with meaningful entities/aggregates/VOs; ports and adapters.
- **CQRS:** separate command handlers from query handlers. Code-level CQRS on the same financial database; no automatic event sourcing, read-replica projection or extra database.
- **Clean/Hexagonal Architecture:** source-code dependencies point inward; application/domain define interfaces; infrastructure implements ports. Controllers/consumers thin.
- **SOLID:** SRP, DIP, ISP and cohesion. Avoid abstraction theater, gigantic services, copy-paste, deep nested conditionals.
- **Typed config:** a dedicated Zod-validated config bootstrap; inject config via NestJS DI. **No `process.env` scattered in application code.** No magic hardcoded ports, images, URLs, cluster IDs or external endpoints; `.env.example` includes safe defaults/placeholders.
- **Transactional correctness:** no cross-DB ACID pretense. After SUCCEEDED, authoritative Banking capture, posted history and University PAID must agree. Each local transition commits with its durable work. Races proven on real PostgreSQL.
- **Services:** independently deployable and communicating. No direct access to another service's DB. Strict explicit ownership.
- **Security:** payer identity from authentication, authoritative amount from invoice, protected OTP/password, logs without sensitive data.

## 2. Implementation discipline

- Pause at the end of each phase for the owner's review before starting the next phase.
- Implement sequentially according to `docs/11-implementation-plan.md`.
- **One vertical slice at a time**, preferably with failing test → implementation → passing test → documentation.
- Before modifying schema or service boundary, inspect and amend an ADR, ERD, API contract and associated tests.
- Never use a solution based solely on an in-memory lock/cache to enforce money invariants.
- No unnecessary infrastructure: Redis, Kafka, Debezium CDC, Saga, Kubernetes and event sourcing require explicit justification and approval.
- No invented user-facing workflow. No registration, partial payment or real banking integrations.
- Any major refactor must preserve existing externally observable behavior and be accompanied by regression tests.
- When you must use retries, define a bounded policy and idempotency semantics. Don't just catch-and-ignore errors.

## 3. After EVERY completed task

1. Run the relevant `lint`, `typecheck`, `unit`, `integration` or `e2e` command; report exact command and result.
2. Check `git diff` / changed files; do not bundle unrelated changes.
3. Update `PROGRESS.md` with done, touched files, tests, known issues, next action and pending decisions.
4. Update specs/diagrams/ADR if behavior or architecture has changed.
5. Present a concise summary, not a claim that the entire project is complete.

**Critical:** Preserve progress after each task; another agent may need to resume after a context/credit reset. Never leave an undocumented half-implemented financial change.

## 4. Expected first deliverable (do not skip)

Produce an initial `docs/decision-review.md` identifying any still-blocking D-01, D-02, D-03, D-04, D-09 and D-14. Recommend one choice for each with tradeoffs, then ask user approval if required. Once resolved, produce editable Use Case, ERD and Architecture diagrams and the first API contract. **Do not start the financial schema/transaction layer before data ownership is approved.**

## 5. End-state acceptance

The finished product must satisfy `docs/12-rubric-traceability.md` with runnable evidence and pass the acceptance tests in `docs/10-testing-and-demo.md`. The top-score quality attributes are goals, not a guaranteed lecturer grade.
