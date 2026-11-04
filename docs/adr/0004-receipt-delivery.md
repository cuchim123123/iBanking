# ADR-0004 — Durable receipt delivery after settlement

**Accepted 2026-11-03 (D-09)**

Commit the receipt outbox intent with the successful capture. A Banking-owned polling worker delivers email through a mail adapter after Banking commits SUCCEEDED and the posted journal with University acceptance evidence. Banking owns SMTP attempts, bounded backoff and terminal delivery failure. Persist the worker's retry schedule and attempt counts so a restart preserves pending work. Relay and SMTP retry exhaustion are observable. SMTP acknowledgment loss can result in duplicate email.

The financial outcome remains SUCCEEDED throughout delivery. Banking stores one receipt intent per successful capture.
