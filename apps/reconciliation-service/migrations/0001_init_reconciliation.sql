-- Logical Database Schema for reconciliation-service (reconciliation_db)
-- Pure database ownership, isolated credentials and migrations.

CREATE TABLE IF NOT EXISTS reconciliation_pages (
  id uuid PRIMARY KEY,
  actor text NOT NULL,
  input_cursor text,
  next_cursor text,
  matched integer NOT NULL,
  quarantined integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS reconciliation_discrepancies (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  discrepancy_type text NOT NULL,
  details jsonb NOT NULL,
  resolved boolean NOT NULL DEFAULT false,
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_discrepancies_resolved
  ON reconciliation_discrepancies (resolved, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_reconciliation_discrepancies_payment_id
  ON reconciliation_discrepancies (payment_id);

CREATE TABLE IF NOT EXISTS settlement_quarantine (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL,
  source text NOT NULL,
  reason text NOT NULL,
  digest text,
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_settlement_quarantine_recorded_at
  ON settlement_quarantine (recorded_at DESC);

CREATE TABLE IF NOT EXISTS work_redrives (
  id uuid PRIMARY KEY,
  work_id uuid NOT NULL,
  service_name text NOT NULL,
  actor text NOT NULL,
  reason text NOT NULL,
  previous_attempts integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
