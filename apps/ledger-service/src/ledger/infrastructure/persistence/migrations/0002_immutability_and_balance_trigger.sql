-- Migration 0002: Harden Ledger Immutability, INV-003 Double-Entry Trigger, and Outbox/Inbox Columns

-- Drop redundant payment_id index (already covered by journals.payment_id UNIQUE constraint)
DROP INDEX IF EXISTS idx_journals_payment_id;

-- Add account_id + occurred_at index on journal_entries
CREATE INDEX IF NOT EXISTS idx_journal_entries_account_occurred
  ON journal_entries (account_id, occurred_at);

-- Replace ON DELETE CASCADE with ON DELETE RESTRICT on journal_entries
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'journal_entries_journal_id_fkey'
  ) THEN
    ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_journal_id_fkey;
  END IF;
  ALTER TABLE journal_entries
    ADD CONSTRAINT journal_entries_journal_id_fkey
    FOREIGN KEY (journal_id) REFERENCES journals(id) ON DELETE RESTRICT;
END $$;

-- Strengthen INV-003 Trigger: Balanced Double-Entry (count >= 2 AND sum = 0 across INSERT/UPDATE/DELETE)
CREATE OR REPLACE FUNCTION verify_journal_balanced() RETURNS trigger AS $$
DECLARE
  target_id uuid;
  balance_sum bigint;
  entry_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_id := OLD.journal_id;
  ELSE
    target_id := NEW.journal_id;
  END IF;

  SELECT coalesce(sum(signed_amount_vnd), 0), count(*)
  INTO balance_sum, entry_count
  FROM journal_entries
  WHERE journal_id = target_id;

  IF entry_count < 2 OR balance_sum <> 0 THEN
    RAISE EXCEPTION 'INV-003 Violation: Journal % must have >= 2 entries and sum = 0 (count = %, sum = %)',
      target_id, entry_count, balance_sum;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.journal_id <> NEW.journal_id THEN
    SELECT coalesce(sum(signed_amount_vnd), 0), count(*)
    INTO balance_sum, entry_count
    FROM journal_entries
    WHERE journal_id = OLD.journal_id;

    IF entry_count < 2 OR balance_sum <> 0 THEN
      RAISE EXCEPTION 'INV-003 Violation: Journal % must have >= 2 entries and sum = 0 (count = %, sum = %)',
        OLD.journal_id, entry_count, balance_sum;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_verify_journal_balanced ON journal_entries;
CREATE CONSTRAINT TRIGGER trg_verify_journal_balanced
AFTER INSERT OR UPDATE OR DELETE ON journal_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION verify_journal_balanced();

-- Append-Only Immutability Triggers on journals and journal_entries
CREATE OR REPLACE FUNCTION prevent_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'INV-003 Violation: Ledger table % is append-only; % is forbidden', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_journals_immutable') THEN
    CREATE TRIGGER trg_journals_immutable
    BEFORE UPDATE OR DELETE ON journals
    FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_journal_entries_immutable') THEN
    CREATE TRIGGER trg_journal_entries_immutable
    BEFORE UPDATE OR DELETE ON journal_entries
    FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();
  END IF;
END $$;

-- Outbox relay tracking columns
ALTER TABLE ledger_outbox_events
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS relay_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN IF NOT EXISTS quarantined_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS idx_ledger_outbox_unpublished
  ON ledger_outbox_events (next_attempt_at, occurred_at)
  WHERE published_at IS NULL AND quarantined_at IS NULL;

-- Consumer inbox payload hash and cached reply envelope
ALTER TABLE consumer_inbox
  ADD COLUMN IF NOT EXISTS payload_hash bytea,
  ADD COLUMN IF NOT EXISTS reply_envelope jsonb;
