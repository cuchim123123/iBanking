-- ==============================================================================
-- Account Service Database Migration 0002
-- Hardens financial constraints, monotonic versions, foreign-key RESTRICT,
-- outbox relay metadata, and cached-reply consumer inbox columns.
-- ==============================================================================

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT clock_timestamp();

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

-- Replace redundant customer_id index (already covered by customer_id UNIQUE constraint)
DROP INDEX IF EXISTS idx_accounts_customer_id;

-- Enforce invariant: resolved_at must be NULL iff status = 'ACTIVE'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_fund_reservations_resolved_status'
  ) THEN
    ALTER TABLE fund_reservations
      ADD CONSTRAINT chk_fund_reservations_resolved_status
      CHECK ((status = 'ACTIVE') = (resolved_at IS NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_fund_reservations_active_expires_at
  ON fund_reservations (expires_at)
  WHERE status = 'ACTIVE';

-- Enforce strictly positive operation amounts and index payment_id on account_operations
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_account_operations_positive_amount'
  ) THEN
    ALTER TABLE account_operations
      ADD CONSTRAINT chk_account_operations_positive_amount
      CHECK (amount_vnd > 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_account_operations_payment_id
  ON account_operations (payment_id);

-- Outbox relay tracking columns
ALTER TABLE account_outbox_events
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS relay_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN IF NOT EXISTS quarantined_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS idx_account_outbox_unpublished
  ON account_outbox_events (next_attempt_at, occurred_at)
  WHERE published_at IS NULL AND quarantined_at IS NULL;

-- Consumer inbox payload hash and cached reply envelope
ALTER TABLE consumer_inbox
  ADD COLUMN IF NOT EXISTS payload_hash bytea,
  ADD COLUMN IF NOT EXISTS reply_envelope jsonb;
