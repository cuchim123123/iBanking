# ADR-0007 — Financial failover safety

**Accepted policy. Production topology pending.**

Banking and University retain separate PostgreSQL authorities under [ADR-0006](0006-hold-first-async-university-settlement.md). Automatic failover is permitted only when the successor can prove it preserves every acknowledged financial commit and the previous writer is reliably fenced. An unreachable endpoint or control-plane lease expiration alone provides neither proof.

Preserve each acknowledged operation's full transaction, including the hold, ledger, OTP authorization, guard, durable outcome, idempotency result and work records as applicable. Preserve commits that supported externally visible financial effects, including dispatch permission, University admission and terminal evidence, Banking callback acknowledgment and capture. After recovery, consume authoritative results only from a validated history.

When continuity or fencing cannot be established, suspend affected financial writes and outward workflow effects. Preserve holds and unknown outcomes. Resume only after validated recovery and reconciliation, with explicit operational authorization for uncertain-history incidents. Prefer correctness and durability over availability.

This decision sets the safety bar. The [HA and recovery evaluation](../postgresql-ha-and-recovery-review.md) compares implementation options and defines qualification tests.
