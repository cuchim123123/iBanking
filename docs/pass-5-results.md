# Architecture remediation Pass 5

## Payment reads

Payment PostgreSQL owns payer-scoped status and history. Dedicated query handlers use read-only SQL adapters and return purpose-built views. History filters against Banking-owned identifiers and the beneficiary name saved from the authorized lookup at initiation. MongoDB can enrich the resulting rows when the Payment sequence and projection generation match. A stale or missing case leaves the committed payment visible.

Student profile search is explicit. It queries the profile fields already available in the projection and reports profile search unavailability separately from financial history. Core Payment queries do not contact University. See the [API contract](06-api-design.md) and [provider-boundary follow-up](provider-boundary-follow-up.md).

The rebuilt projection takes Payment rows, outbox, and payer sequence in one PostgreSQL snapshot. The approved operating procedure pauses projection writers, preserves the existing Kafka group, and resumes replay. Legacy history leaves unavailable beneficiary names unknown. University settlement evidence and ledger capture evidence keep their existing source boundaries.

## Verification

- All 14 tests passed on disposable PostgreSQL and MongoDB. They verified stale and missing history, payer isolation, microsecond cursor ties, literal search, and a replica-set rebuild with generation advancement.
- All five end-to-end cases passed on the upgraded Compose fixture. They covered Chromium, SSE balance and reconnect, a rejected University payment, and Banking-owned history search with a stale MongoDB case, a deleted case, and an unavailable profile search. The stale and missing cases checked committed Payment, Account, Ledger, and University records directly.
- All 13 live Compose cases passed, including database role isolation, concurrent balance and obligation protection, participant and worker outages, partner retry recovery, Redis restart and OTP reissue, and Debezium restart recovery.
- All 560 unit tests passed across 142 suites. Architecture violations fell from 109 to 92 with unchanged checks and zero added violations. Workspace lint, workspace and database-test type checks, Payment Prisma validation, and diagram validation passed. The diagram validator reported three existing canvas warnings.
- The first full-stack startup exposed a NestJS filter dependency and a removed fixture bridge. The corrected filter booted on the recovered fixture. The completed run left zero running fixture containers and retained the existing volumes.

See the [file inventory](pass-5-change-index.md) for the full set of changes.

## Deployment and measurement

Deploy the nullable beneficiary column and compatible Payment read RPCs before updating the projection service. The new history index is scoped by payer and sort key. On a populated production database, build the same index concurrently before startup applies the idempotent index migration to avoid blocking payment writes.

The existing direct PostgreSQL status benchmark measured 214–278 reads/s at one reader and 1,684–1,750 reads/s at eight readers while the fixture build was running. This is a measurement of the unchanged status DAO. The new gRPC and projection path still needs matched p95, p99, and PostgreSQL load measurements during projection loss.
