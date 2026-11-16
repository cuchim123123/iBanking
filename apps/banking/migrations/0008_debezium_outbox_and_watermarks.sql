-- Banking Write DB additions for Debezium Outbox CDC, monotonic versioning,
-- per-payer read watermarks, and idempotent notification delivery tracking.

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE TABLE IF NOT EXISTS payer_watermarks (
  payer_id uuid PRIMARY KEY REFERENCES customers(id),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS debezium_heartbeat (
  id integer PRIMARY KEY,
  last_heartbeat timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO debezium_heartbeat (id, last_heartbeat)
VALUES (1, clock_timestamp())
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL CHECK (aggregate_version > 0),
  payer_id uuid NOT NULL,
  payer_seq bigint NOT NULL CHECK (payer_seq >= 0),
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (aggregate_type, aggregate_id, aggregate_version, event_type)
);

CREATE INDEX IF NOT EXISTS outbox_events_occurred ON outbox_events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS outbox_events_payer_seq ON outbox_events (payer_id, payer_seq ASC);

CREATE TABLE IF NOT EXISTS email_deliveries (
  dedupe_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('OTP_EMAIL', 'RECEIPT_EMAIL')),
  payment_id uuid NOT NULL REFERENCES payments(id),
  status text NOT NULL CHECK (status IN ('ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN', 'SKIPPED_EXPIRED', 'DLQ')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
