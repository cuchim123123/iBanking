# Architecture remediation roadmap

## Scope and review gates

The maintenance baseline is the existing Banking and University deployment boundary, including the Student service, the Banking services and their owned databases, the hold-first saga, Kafka and Debezium, the existing Redis roles, and the MongoDB projection. Keep the current tuition workflow, public contracts, and operating capabilities through the refactor. ADR-0011 payment-platform generalization remains a separate proposal.

The owner approved the Pass 0 baseline and authorized Pass 1 on 6 December 2026. Each later pass needs its own review. A pass must ship a coherent improvement to both behavior and architecture. Apply these checks to every touched use case.

| Architectural requirement      | Evidence required at review                                                                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inward dependencies            | Domain and application compile without NestJS, infrastructure, external clients, generated models or transport types. Move adapters and runtime glue to the edge. Shared domain primitives must have identical semantics and pure dependencies. Review direct, transitive and type-only imports. |
| Behavior and ownership         | Show which aggregate or local domain policy owns each decision, and who owns the data and the transaction. Test allowable transitions, illegal transitions and replays through that entry point. Keep persistence guards as defense in depth.                                                    |
| Scoped use cases and ports     | A command's `<use-case>.command.ts` and `<use-case>.handler.ts` share one folder. Queries have dedicated handlers with `execute()`. Separate command repositories from query read ports. Handlers own coordination, using small ports scoped to what they need.                                  |
| Adapter responsibilities       | Controllers, consumers and scheduling entry points authenticate, decode, map, dispatch and acknowledge. Keep decisions and transaction coordination in the use case. Keep network I/O outside held database locks.                                                                               |
| Transaction and read contracts | Show the local UoW, locks, order and fencing, the writes it commits together and the effects processed later. Queries return purpose-built DTOs through read DAOs. Include freshness, authorization and unavailable outcomes in the read contract.                                               |
| Cohesion and simplicity        | Show before/after call flows and files. Remove any superseded path the pass replaces once callers and persisted work are compatible. Split classes by reasons to change. Retain one cohesive method when splitting would obscure the transaction. Introduce interfaces for real boundaries.      |
| No new architecture debt       | Architecture fitness tests pass without new baseline entries. Delete entries resolved by the pass. Use review to assess domain behavior, thin adapters, transaction ownership and cohesion where static checks cannot prove the property.                                                        |

Compare the affected hot paths to the Pass 0 measurements. Choose representative additional traffic and collect paired measurements before editing if a pass changes a path beyond the status DAO. Preserve at-least-once delivery, ordering by the correct key, durable deduplication and quarantine, recovery from lost acknowledgments and the point of no return after University acceptance. Passes that repair a finding must turn its characterization test into a desired-behavior regression in the same change.

## Pass 0 · Reproducible baseline

**Functional acceptance.** Capture the existing defects as explicit characterizations. Exercise current code on disposable real infrastructure where possible. Record what each test drives and where it stops. Run lint, typecheck, units and schema diagram validation. Measure a real representative read path with known fixture size, concurrency and environment. Leave runtime code and existing work intact.

**Architectural acceptance.** Inventory current exceptions and install checks that reject new ones. Verify the checks on deliberate invalid dependencies and handler structures. Align data diagrams with the SQL and read model. Treat diagrams as descriptions of the current schema.

## Pass 1 · University evidence and financial deletion boundaries

**Functional acceptance.** Bind partner outcomes to the durable request and payment before they permit a financial action. A transport error or inconclusive response keeps the hold recoverable. University samples decision time after both locks and checks identity, amount, version and eligibility atomically. Admin actions preserve admissions, holds and financial history. Disable unbound direct release. Prove cutover with the real lock barrier, conflicting outcomes, cleanup races and duplicate requests.

**Architectural acceptance.** Implement a dedicated command handler for applying the partner decision, with shared evidence validation in a pure domain policy. Submit, inquiry, closure and callback adapters translate to the same local evidence model and invoke it. Keep Tuition admission and decision handlers in their own command pairs and make the clock contract explicit on the decision UoW. Keep destructive-action eligibility at the use-case/domain boundary, backed by database constraints. Remove duplicate outcome interpretation in the touched paths.

## Pass 2 · Participant proof and saga ownership

**Functional acceptance.** Correctly correlate the command, bank/payment/debt, account, step and immutable effect in each participant response. Require a real journal ID. Keep compensation behind proven rejection, retain the successful obligation guard, and finish accepted payments through capture and ledger posting even after retries, duplicate replies or worker replacement. Verify mixed versions, rollback, stale claim and ledger-commit-before-ack scenarios.

**Architectural acceptance.** Payment and its process manager enforce the next permitted action through intent-specific methods. The handler loads locked state and persists the returned changes with inbox/outbox in the same local transaction. Replace the broad transaction handle in the affected workflow with constrained transaction-scoped repositories. Split the large saga coordinator by orchestration responsibility, keeping attempt scheduling, partner calls, and financial transitions separate. Keep consumers and schedulers as dispatch adapters. Remove replaced direct participant-write paths only after compatible replay and a persisted-step inventory.

## Pass 3 · Recovery, retention and notification

**Functional acceptance.** New terminal records become visible after a completed multi-page scan. Lost cursors, concurrent workers, retries and redrives cannot skip valid work. Reconciliation applies partner proof through Payment and verifies actual Account/Ledger evidence. A notification claim fences stale completion and retains one logical retry or DLQ record across crashes. Receipt delivery remains independent of the completed financial state. Test ambiguous SMTP responses without promising exactly-once mail.

**Architectural acceptance.** Reconciliation owns its audit state and cursor. Scan, compare and redrive are separately testable use cases over owner ports. Redrive requests go through the owning command rather than issuing participant mutations. Notification owns its state machine, with claim/send/complete responsibilities and an explicit transaction at each DB boundary. Move Kafka offsets, backoff and DLQ delivery out of email policy. Retire duplicate retry routing after pending jobs remain replayable.

## Pass 4 · OTP lifecycle and authorization

**Functional acceptance.** Active OTPs are globally unique, single-use and valid for at most five minutes. Old generations cannot verify, lock, finalize or erase successors. An acknowledged durable authorization remains idempotent through crashes, Redis loss, RPC retries and reordered events. Tests cover synchronized concurrent verifies, reissue, delivery and wrong-code replay.

**Architectural acceptance.** Use distinct paired commands for issuance, reissue, verification and delivery claim. The challenge model owns version, validity and attempt decisions. The Redis adapter performs the atomic operations needed to uphold those decisions. PostgreSQL stores generation-bound proof, and the Verification handler owns sequencing across its separate stores. Inject time, entropy and crypto through narrow boundaries. Keep Payment authorization policy local and remove repeated RPC-code/status inference from handlers.

## Pass 5 · Payment reads and visible completion

**Functional acceptance.** After authoritative success, a payer can see the correct posted transaction despite a stale or missing projection. Wallet and the matching University obligation agree. Lag, outage, replay, reconnect and generation change preserve truthful status or signal unavailability. Pagination and filters are stable for their supported data. Rebuild preserves coverage and verified owner evidence.

**Architectural acceptance.** Add dedicated Payment history and status query handlers over payer-scoped read ports/DAOs. Projection routing verifies actual coverage through read contracts. Separate version-aware projection merge, Mongo transaction persistence, snapshot/rebuild and SSE dispatch. Split the Banking dashboard by UI and asynchronous-state responsibility, keeping payment completion coordination in one place. Remove stale fallbacks and unreachable projection adapters after checking supported replay.

## Pass 6 · Remaining bounded-context cleanup and retirement

**Functional acceptance.** University admin actions target the intended obligation/version. Student synchronization covers all pages and preserves identity through updates. Existing login, wallet, tuition, payment, receipts and recovery behaviors still pass. Legacy routes, stored steps and formats are retired only after documenting compatibility and remaining callers.

**Architectural acceptance.** Resolve the remaining command-pair, pure-layer and query-port exceptions in the touched modules. Finish admin and student command ownership, remove duplicated policies, and narrow shared package exports. Route optimized reads through DAOs and move wire mapping to adapters. Split only the remaining classes with demonstrably separate responsibilities. Show an empty or explicitly owner-reviewed fitness ledger before sign-off.

**Rollout.** Upgrade Student Management before Tuition and University Web so the paged response is available to both consumers. Keep Student's list response compatible when `limit` is absent. Roll out the Tuition admin write contract with the console and require operators to reload before mutating. Requests without an explicit obligation precondition fail validation. Existing saga formats remain supported until the retention and replay evidence required by Pass 2 is available.

## Pass 7 · Operational verification and release review

**Functional acceptance.** Validate new and upgrade databases, deployment startup, end-to-end and fault suites, diagram/API parity and repeatable loads. Show safe pending behavior and recovery where dependency failures are expected. Record throughput, p95/p99, pool waits, oldest outstanding holds, retry counts and lag under matched conditions. No unresolved critical blocker.

**Architectural acceptance.** Audit actual deployed routes, startup wiring, role permissions, local persistence, data ownership, migrations and recovery entry points against the accepted docs and code. The final matrix identifies accountable owners for each remaining exception. The production identity mechanism, retention objectives and HA choices remain separate decisions.

## Decisions before later work

- The owner approved hard deletes, bulk clearing, direct balance edits and manual PAID for disposable fixtures only. New account closure, adjustments and external settlement workflows remain outside this roadmap.
- Pass 2 uses the approved narrow PostgreSQL transaction adapters for lock-sensitive writes. Retiring legacy saga payloads requires evidence from live retention, broker and CDC backlog, persisted sagas, cached replies, and supported replay. See the [rollout plan](pass-2-wire-compatibility.md).
- Pass 3 operator execution requires a separate Payment recovery credential. Retention and recovery targets remain open. Pass 4 requires a fresh OTP after cache loss while the durable window is open and preserves any committed verification. See [ADR-0012](adr/0012-otp-generation-and-cache-loss.md).
- Pass 5 keeps core history search on Banking-owned identifiers and saved payment-time details. Student profile search is a separate scope. Rebuild runs with projection writers paused and resumes the existing Kafka group afterward. See the [API contract](06-api-design.md) and [rebuild procedure](13-operations-runbook.md#mongodb-projection-rebuild-opsrebuild-read-model).
- The [provider-boundary follow-up](provider-boundary-follow-up.md) records existing University-specific dependencies and a future migration direction. It leaves the current University workflow and the scope of this roadmap intact.
