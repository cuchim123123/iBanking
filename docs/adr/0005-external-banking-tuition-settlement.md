# ADR-0005 — External Banking and University Tuition settlement

**Historical workflow.** [ADR-0006](0006-hold-first-async-university-settlement.md) supersedes the debit-first protocol. The ownership and one-bank scope carry forward. Accepted 2026-11-04. Supersedes D-03 and D-14 in ADR-0001 and revises D-04 in ADR-0003. D-01 and D-02 retain one immutable issued obligation per MSSV in the simulation.

One simulated bank serves every payer. External payment channels are outside scope. Banking owns money, OTP, ledger, payment history and durable workflow. University owns students, canonical obligations and settlement status. Each has its own PostgreSQL database.

Use durable Banking orchestration over authenticated HTTP. Atomically acquire an obligation guard and debit in Banking. Confirm at University with the same stable payment ID until its durable outcome is known. University validates the invoice identity, amount, version and eligibility and records acceptance or terminal rejection atomically. Banking succeeds only after matching acceptance. Reverse only after matching terminal rejection. Release a rejected claim only when the linked full credit commits. Retain a successful claim. Temporary pending debits are visible and accepted for exceptional failure cases.

See [persistence and state rules](../07-data-and-concurrency.md), [API contracts](../06-api-design.md) and [verification plan](../10-testing-and-demo.md).
