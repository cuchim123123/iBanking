-- Migration 0001: Initialize Notification Service database schema
CREATE TABLE IF NOT EXISTS email_deliveries (
  dedupe_key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('OTP_EMAIL', 'RECEIPT_EMAIL')),
  payment_id uuid NOT NULL,
  recipient_email text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN', 'SKIPPED_EXPIRED', 'DLQ')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_payment_id ON email_deliveries (payment_id);
CREATE INDEX IF NOT EXISTS idx_email_deliveries_status ON email_deliveries (status);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
