# Pass 7 changed files

| File                                                                                    | Change                                                                                                |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [PROGRESS.md](../PROGRESS.md)                                                           | Records the local release decision, evidence and next review gate.                                    |
| [README.md](../README.md)                                                               | Aligns local topology, routes, startup, data preservation and test commands with the deployed stack.  |
| [docs/02-business-rules-and-open-decisions.md](02-business-rules-and-open-decisions.md) | Records the approved versioned OPEN obligation edit and the Banking authorization snapshot.           |
| [docs/03-architecture-and-boundaries.md](03-architecture-and-boundaries.md)             | Corrects University ports and the partner authentication description.                                 |
| [docs/13-operations-runbook.md](13-operations-runbook.md)                               | Corrects reconciliation queries and documents safe stop/resume for local University database volumes. |
| [docs/diagrams/03-architecture.puml](diagrams/03-architecture.puml)                     | Aligns ports, HTTP routing, account inquiry and Student synchronization with deployment.              |
| [docs/diagrams/previews/03-architecture.svg](diagrams/previews/03-architecture.svg)     | Regenerates the architecture diagram with the pinned renderer.                                        |
| [docs/diagrams/previews/manifest.json](diagrams/previews/manifest.json)                 | Refreshes the architecture source and SVG fingerprints.                                               |
| [docs/openapi.yaml](openapi.yaml)                                                       | Repairs the timeline references and the versioned OTP reissue and pending response definitions.       |
| [docs/pass-7-architecture-review.md](pass-7-architecture-review.md)                     | Reviews and assigns all 65 findings and documents operational ownership.                              |
| [docs/pass-7-benchmark.json](pass-7-benchmark.json)                                     | Stores the paired sample measurements without fixture credentials or payment IDs.                     |
| [docs/pass-7-change-index.md](pass-7-change-index.md)                                   | Lists every file changed in the pass.                                                                 |
| [docs/pass-7-results.md](pass-7-results.md)                                             | Records verification, benchmark interpretation, upgrade rehearsal and remaining release gates.        |
| [scripts/release-benchmark.mjs](../scripts/release-benchmark.mjs)                       | Runs matched live workloads, gathers owner metrics, and rechecks an upgraded payment.                 |
| [tests/release-readiness.test.mjs](../tests/release-readiness.test.mjs)                 | Verifies migrations, role isolation, routes and OpenAPI references on the candidate.                  |
| [tests/support/release-compose.mjs](../tests/support/release-compose.mjs)               | Keeps release probes scoped to approved disposable Compose fixtures and provides bounded requests.    |
