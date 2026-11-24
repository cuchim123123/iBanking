-- Migration 0004: Restore Debezium WAL CDC for account_db outbox

CREATE TABLE IF NOT EXISTS debezium_heartbeat (
  id integer PRIMARY KEY,
  last_heartbeat timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO debezium_heartbeat (id, last_heartbeat)
VALUES (1, clock_timestamp())
ON CONFLICT (id) DO NOTHING;

DROP INDEX IF EXISTS idx_account_outbox_unpublished;

ALTER TABLE account_outbox_events
  DROP COLUMN IF EXISTS published_at,
  DROP COLUMN IF EXISTS relay_attempts,
  DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS quarantined_at,
  DROP COLUMN IF EXISTS last_error;

CREATE INDEX IF NOT EXISTS idx_account_outbox_events_occurred_at
  ON account_outbox_events (occurred_at);
