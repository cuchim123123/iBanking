# Copy/Paste Starter Instruction for Your Coding Agent

You are implementing my TDTU SOA midterm iBanking tuition-payment simulation. I have provided an authoritative specification pack in this repository.

**First read** `AGENTS.md`, `README.md`, `PROGRESS.md`, and every `docs/*.md` file, especially `00-source-analysis`, `01-srs`, `02-business-rules-and-open-decisions`, `03-architecture-and-boundaries`, `05-engineering-standards`, `07-data-and-concurrency`, `10-testing-and-demo`, and `12-rubric-traceability`.

Required implementation standards: **DDD, code-level CQRS, Clean/Hexagonal Architecture, SOLID, pure domain, application-defined ports, infrastructure adapters, thin controllers/consumers, strict bounded-context ownership, Zod-validated injectable configuration, no scattered `process.env`, no hardcoded external configuration, no copy-paste or deep nested conditionals**.

**Task now:** Inspect existing repository and git status. Do not change code immediately. Perform Phase 0 and Phase 1 from `docs/11-implementation-plan.md`: validate source requirements and rubric coverage, identify genuinely blocking decisions, propose the decisions/rationale, and prepare editable Use Case Diagram, ERD, C4/Microservices Architecture Diagram, Payment State Diagram, Payment Sequence Diagram and draft OpenAPI contracts. Ask me to approve only blocking business/architecture choices before implementing financial persistence. Never assume two independent databases can commit atomically.

After approval, implement **sequentially by vertical slice** with tests and update `PROGRESS.md` **after every completed task**. Before coding each slice, show its short plan, files to change, requirement IDs and verification commands. Stop on material ambiguity, broken invariant or conflicting uncommitted changes; don't silently guess or overwrite. Tests must include the two real-PostgreSQL concurrency races and OTP uniqueness/expiry/replay. Make sure every required rubric deliverable is implemented and can be demonstrated.

For now, return: repository findings, the current phase, source-grounded open decisions, and the exact Phase 1 artifacts you will create. Do not claim tests or files exist unless verified.
