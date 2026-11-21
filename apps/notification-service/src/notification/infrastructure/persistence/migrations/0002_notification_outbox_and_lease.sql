-- ==============================================================================
-- Notification Service Database Migration 0002
-- Adds IN_PROGRESS lease status for 3-phase decoupled TX execution and
-- creates notification_outbox_events for durable delivery-recorded/retry/DLQ publishing.
-- ==============================================================================

ALTER TABLE email_deliveries
  ADD COLUMN IF NOT EXISTS lease_until timestamptz;

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  JOIN pg_class t ON c.conrelid = t.oid
  WHERE t.relname = 'email_deliveries'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%status%'
    AND pg_get_constraintdef(c.oid) NOT LIKE '%IN_PROGRESS%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE email_deliveries DROP CONSTRAINT %I', constraint_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_email_deliveries_status_v2'
  ) THEN
    ALTER TABLE email_deliveries
      ADD CONSTRAINT chk_email_deliveries_status_v2
      CHECK (status IN ('IN_PROGRESS', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN', 'SKIPPED_EXPIRED', 'DLQ'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS notification_outbox_events (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  relay_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  quarantined_at timestamptz,
  last_error text
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_unpublished
  ON notification_outbox_events (next_attempt_at, occurred_at)
  WHERE published_at IS NULL AND quarantined_at IS NULL;
