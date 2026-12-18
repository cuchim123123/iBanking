# Architecture remediation Pass 4

## Generation and recovery

Verification now serializes a payment’s issuance, replacement, delivery claim and proof commit through the same PostgreSQL transaction lock. PostgreSQL owns the current generation and deadline. Redis owns the volatile challenge, active-code reservation, attempt counters and encrypted delivery payload. Cache changes are conditional on the expected challenge ID.

An eligible payment whose unverified OTP disappears requires explicit reissue. Reissue advances the durable generation and avoids reusing recently issued codes for that payment. A committed verification can still be replayed with the same code and idempotency key. A delayed result for an older challenge cannot write verification or lockout evidence, erase the replacement, or consume its attempt budget.

Banking records the newest challenge generation it receives and supplies that generation on verification requests. An older issuance reply cannot move its cached deadline backward. Verification handles expiry under the same fence as replacement. Banking acknowledges legacy expiration events without transitioning the payment. Verified and locked results still use the existing Payment transition and saga paths.

## Verification evidence

- All 22 integration tests passed on isolated PostgreSQL and Redis. The race test observed PostgreSQL block a competing replacement until verification committed. Tests checked that stale success and lockout results could neither change the replacement nor consume its attempts, and that an OTP cached by a rolled-back issuance could not authorize a payment. The tests also covered committed verification replay after Redis loss, legacy evidence, bounded delivery leases, atomic attempt replay, and exactly one verification event. The disposable fixture was removed after testing.
- All 561 unit tests passed across 143 suites. Workspace lint, strict workspace and integration type checks, and both Prisma schema validations passed. Diagram validation passed with three existing canvas warnings.
- All four end-to-end cases and 13 Compose checks passed after upgrading Payment and Verification on the existing fixture databases. These checks covered Chromium, HTTP and SSE, rejected and successful payments, financial concurrency and crash recovery, and OTP reissue after a real Redis restart. The isolated stack was stopped and its volumes retained.
- Architecture violations fell from 126 to 109. The fitness checker stayed unchanged, with zero new violations.

## Release notes

The PostgreSQL migrations expand both owners’ schemas. They preserve legacy verification evidence and carry forward a previous challenge identity when the retained issuance outbox supports it. Apply the schema expansions and quiesce older Verification writers during the cutover. The v1 event consumer accepts historical lockout and expiry spellings. See [ADR-0012](adr/0012-otp-generation-and-cache-loss.md).

The per-payment transaction holds its lock during a bounded Redis call. Production measurements still need to cover lock and connection pool waits, reissue latency, and throughput under Redis failures. Measure those before choosing production load limits.

See all touched paths in the [file inventory](pass-4-change-index.md).
