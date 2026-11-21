-- ==============================================================================
-- Verification Service Database Migration 0002
-- Hardens OTP replay idempotency, ciphertext scrubbing, outbox relay metadata,
-- and partial active expiry indexing.
-- ==============================================================================

ALTER TABLE otp_verifications
  ADD COLUMN IF NOT EXISTS verify_idempotency_key text;

ALTER TABLE otp_delivery_payloads
  ALTER COLUMN encrypted_otp DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_otp_challenges_active_expires
  ON otp_challenges (expires_at)
  WHERE status = 'ACTIVE';

ALTER TABLE otp_outbox_events
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS relay_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN IF NOT EXISTS quarantined_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS idx_otp_outbox_unpublished
  ON otp_outbox_events (next_attempt_at, occurred_at)
  WHERE published_at IS NULL AND quarantined_at IS NULL;

ALTER TABLE consumer_inbox
  ADD COLUMN IF NOT EXISTS payload_hash bytea,
  ADD COLUMN IF NOT EXISTS reply_envelope jsonb;
