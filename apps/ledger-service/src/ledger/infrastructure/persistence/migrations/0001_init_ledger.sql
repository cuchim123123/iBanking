-- Migration 0001: Initialize Ledger Service database schema

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id uuid PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Seed canonical clearing accounts if not exist
INSERT INTO ledger_accounts (id, code, name)
VALUES
  ('00000000-0000-4000-8000-000000000001', 'TUITION_POSTING', 'Tuition Posting Clearing Account')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS journals (
  id uuid PRIMARY KEY,
  payment_id uuid UNIQUE NOT NULL,
  operation text NOT NULL CHECK (operation IN ('CAPTURE', 'ADJUSTMENT')),
  posted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_journals_payment_id ON journals (payment_id);

CREATE TABLE IF NOT EXISTS journal_entries (
  journal_id uuid NOT NULL REFERENCES journals(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  signed_amount_vnd bigint NOT NULL CHECK (signed_amount_vnd <> 0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (journal_id, account_id)
);

CREATE TABLE IF NOT EXISTS ledger_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);

-- Invariant INV-003 Trigger: Balanced Double-Entry
CREATE OR REPLACE FUNCTION verify_journal_balanced() RETURNS trigger AS $$
DECLARE
  balance_sum bigint;
BEGIN
  SELECT coalesce(sum(signed_amount_vnd), 0) INTO balance_sum
  FROM journal_entries WHERE journal_id = NEW.journal_id;
  IF balance_sum <> 0 THEN
    RAISE EXCEPTION 'INV-003 Violation: Journal % is unbalanced (sum = %)', NEW.journal_id, balance_sum;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_verify_journal_balanced'
  ) THEN
    CREATE CONSTRAINT TRIGGER trg_verify_journal_balanced
    AFTER INSERT OR UPDATE ON journal_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION verify_journal_balanced();
  END IF;
END $$;
