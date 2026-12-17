# Saga wire compatibility and rollout

## Expand

Keep the existing Account and Ledger command/reply topics and `.v1` event names. The upgraded consumers validate the kind, step, status, UUID correlation, amount and required effect fields. The Account consumer checks the Kafka key against the owning account and the Ledger consumer checks the payment key. A rejected or incomplete message never becomes evidence of an applied financial operation. A success envelope is still only an observation until Payment verifies the current command and the owner's stored effect.

Apply the additive Account and Ledger inbox migrations before deploying compatible consumers. Both versions keep writing the v1 payload digest in `payload_hash`. Upgraded consumers additionally write the operation- and key-bound `identity_hash`. Previous rows with a null identity hash require a matching v1 digest and independent owner evidence before their successful replies can be replayed. Existing Payment reply inbox rows still stop the same reply ID during overlap. An active legacy receipt without a proof hash remains uncertain and cannot advance a new settlement.

The decoder accepts both the legacy payload and an expanded form. Expanded requests carry optional `payload.identity` with the payer account, amount and claimed University identity. Expanded successful replies can carry optional `payload.proof` with the participant's recorded account and amount. A participant owns only its own effect. Requested identity and independently read owner evidence must agree. Default writers continue to emit the legacy payload. Keep Kafka keys and the bytes of any existing command payload stable across retries of its command ID. Never retrofit fields into a pending retry or cached reply.

Account `GetReservation` adds Protobuf fields 5–7 for account ID, resolved time and release reason. Deploy Account's additive response first. Older callers ignore the new fields and upgraded Payment treats unset or empty owner fields as missing evidence. Ledger inquiry already provides the authoritative journal ID, payment ID and signed entries. For insufficient legacy evidence, inquire with the owner. A missing record, unavailable owner, unmatched account/amount, or contradictory terminal result cannot advance the saga. Preserve the evidence and quarantine contradictions for explicit investigation. Never synthesize a journal ID, an ownership assertion or a settlement timestamp.

## Gate before expanded producers

First run compatible Account, Ledger and Payment consumers against real legacy backlog and pending operations in an isolated deployment. Include the normal broker, retry, cached-reply and supported replay paths. Verify broker keys, receiver groups, owner inquiry scope, idempotency and monitored quarantine behavior. Check that the newly deployed Account owner returns its additive fields before letting Payment rely on them. Before replaying old Ledger commands, inspect pending and parked postings against bound University acceptance and the captured Account reservation. Quarantine contradictory commands and preserve evidence. Freeze `TUITION_WINDOW_SECONDS` until active legacy reserve command IDs drain, because retries serialize that setting under the same ID. An operator rollback to a legacy consumer must not leave it receiving new-only payload shapes. Until this gate is observed in the target environment, leave legacy writers enabled and expanded writing disabled.

## Contract after observed drain

The topic initializer creates new saga command and reply topics with `retention.ms=86400000` and saga DLQ with `retention.ms=2592000000`. It skips existing topics, so those defaults alone do not establish live retention. PostgreSQL outbox pruning defaults to 24 hours and uses an independently configured `OUTBOX_RETENTION_HOURS`. CDC offsets and replication slots can retain unpublished work, even when a consumer group appears caught up. Cached participant replies and persisted sagas can produce legacy work independently of broker retention.

Use these observations to decide when to remove legacy reads. A fixed wait based on the 24-hour or 30-day defaults is insufficient.

1. Record the last legacy emission by producer and actual effective topic retention. Capture per-partition end, committed and earliest offsets. Confirm all compatible consumer groups passed the recorded legacy boundary. Account for paused, replaced and recovering consumers.
2. Inventory outbox, CDC and downstream retry backlog. Check connector state and publication lag, retained outbox rows and retries that can still emit a legacy payload. Confirm participant inbox caches cannot re-emit a legacy reply for a command still supported for redelivery.
3. Inventory persisted saga status and active command IDs by step, including parked and stalled operations, alongside any operator redrive policy. Resolve or quarantine uncertain operations by querying the authoritative owner. A legacy row that cannot be reconciled is a rollout blocker.
4. Inspect saga DLQ and any archives covered by the supported replay policy. Retain compatible readers while replay of legacy items remains supported. Record any retirement of archive or replay support as an explicit release decision.
5. Disable legacy emitters only after expanded consumers and owner evidence are ready. Confirm v1 and expanded messages interoperate through retry and lost acknowledgments. Remove legacy parsing only when all legacy writers and replay sources have drained and no live saga requires them.

No live retention, backlog, persisted-state or replay inventory was established by the contract unit tests. Contracting the protocol stays gated on that inventory.
