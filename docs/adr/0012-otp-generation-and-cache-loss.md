# ADR-0012 · OTP generation and cache loss

**Status** Approved 2026-12-18.

Unverified OTP secrets remain volatile. After Redis loss, the customer requests a fresh code while the current durable OTP window is open. A committed verification or lockout remains authoritative in PostgreSQL. Verification replay requires the same code and idempotency key.

Verification owns the current challenge ID, generation, and deadline in PostgreSQL. Issuance, replacement, delivery claims, and verification share one payment-scoped PostgreSQL transaction lock. The worker calls Redis with its configured command deadline while holding that lock. Redis atomically reserves active codes, checks the expected challenge before altering attempt counters, and holds the encrypted delivery payload. The PostgreSQL generation and corresponding outbox message commit together. A Redis write left behind by a rolled-back SQL transaction has no matching durable challenge and cannot authorize, lock out, or deliver. Explicit reissue can recover it while the durable window is open.

Banking records the latest generation returned by Verification and supplies it with verification requests. Its local deadline is a display and legacy compatibility value. An older RPC reply cannot replace a newer deadline. The live Verification owner decides expiration for a known challenge under the same fence that admits reissue. Only committed verification and lockout events trigger asynchronous Payment transitions. A legacy expiration event may be stale and is acknowledged without changing Payment.

Roll out the nullable evidence columns and generation tables before using the new writers. The Verification migration derives legacy active identity from retained issuance events and preserves previously committed evidence as stored. Existing Payment and Kafka contracts continue to carry v1 messages. The expanded reader accepts historical lockout and expiration spellings. Stop old Verification writers during cutover because they do not take the generation lock. Preserve Kafka offsets and eligible outbox events according to actual backlog and replay requirements.

The per-payment fence limits concurrent work for that payment. Because a bounded Redis call sits inside the local transaction, measure pool wait, lock hold time, and owner latency under outages before production rollout. HMAC fingerprints let the same payment avoid reusing recent codes after Redis loss. The new metadata includes fingerprints and request keys, so storage access and retention require the same controls as existing verification evidence.
