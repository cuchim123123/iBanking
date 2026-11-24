-- Migration 0003: Restore Debezium WAL CDC for notification_db outbox and drop unused status index

CREATE TABLE IF NOT EXISTS debezium_heartbeat (
  id integer PRIMARY KEY,
  last_heartbeat timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO debezium_heartbeat (id, last_heartbeat)
VALUES (1, clock_timestamp())
ON CONFLICT (id) DO NOTHING;

DROP INDEX IF EXISTS idx_notification_outbox_unpublished;
DROP INDEX IF EXISTS idx_email_deliveries_status;

ALTER TABLE notification_outbox_events
  DROP COLUMN IF EXISTS published_at,
  DROP COLUMN IF EXISTS relay_attempts,
  DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS quarantined_at,
  DROP COLUMN IF EXISTS last_error;

CREATE INDEX IF NOT EXISTS idx_notification_outbox_events_occurred_at
  ON notification_outbox_events (occurred_at);
