-- ==============================================================================
-- Payment Service Database Migration 0002
-- Hardens Payment OCC, SUCCEEDED immutability trigger, partial unique obligation
-- settlement index (INV-002), two-phase payment_operations, active_command_id,
-- payer_watermarks, and outbox/inbox metadata.
-- ==============================================================================

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS otp_expires_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_succeeded_obligation
  ON payments (obligation_id)
  WHERE status = 'SUCCEEDED';

CREATE INDEX IF NOT EXISTS idx_payments_payer_created_desc
  ON payments (payer_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_succeeded_payment_regression() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'SUCCEEDED' AND NEW.status <> 'SUCCEEDED' THEN
    RAISE EXCEPTION 'INV-002 Violation: Cannot transition payment % out of terminal SUCCEEDED status to %',
      OLD.id, NEW.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_payments_succeeded_immutable') THEN
    CREATE TRIGGER trg_payments_succeeded_immutable
    BEFORE UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION prevent_succeeded_payment_regression();
  END IF;
END $$;

-- Expand payment_sagas columns and status check constraint
ALTER TABLE payment_sagas
  ADD COLUMN IF NOT EXISTS active_command_id uuid,
  ADD COLUMN IF NOT EXISTS command_dispatched_at timestamptz;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_sagas_status_check') THEN
    ALTER TABLE payment_sagas DROP CONSTRAINT payment_sagas_status_check;
  END IF;
  ALTER TABLE payment_sagas
    ADD CONSTRAINT payment_sagas_status_check
    CHECK (status IN ('AWAITING_OTP', 'RUNNING', 'COMPLETED', 'FAILED', 'COMPENSATING', 'STALLED'));
END $$;

-- Expand payment_operations for two-phase idempotency
ALTER TABLE payment_operations
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  ADD COLUMN IF NOT EXISTS payment_id uuid,
  ADD COLUMN IF NOT EXISTS lease_until timestamptz,
  ALTER COLUMN response DROP NOT NULL;

-- Drop silent duplicate UNIQUE constraint on payment_outbox_events and add relay columns
ALTER TABLE payment_outbox_events
  DROP CONSTRAINT IF EXISTS payment_outbox_events_aggregate_type_aggregate_id_aggregate_key,
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS relay_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN IF NOT EXISTS quarantined_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS idx_payment_outbox_unpublished
  ON payment_outbox_events (next_attempt_at, occurred_at)
  WHERE published_at IS NULL AND quarantined_at IS NULL;

-- Expand consumer_inbox and university_inbox
ALTER TABLE consumer_inbox
  ADD COLUMN IF NOT EXISTS payload_hash bytea,
  ADD COLUMN IF NOT EXISTS reply_envelope jsonb;

ALTER TABLE university_inbox
  ADD COLUMN IF NOT EXISTS evidence_hash text;

-- Authoritative per-payer monotonic sequence counter for payment domain events
CREATE TABLE IF NOT EXISTS payer_watermarks (
  payer_id uuid PRIMARY KEY,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
