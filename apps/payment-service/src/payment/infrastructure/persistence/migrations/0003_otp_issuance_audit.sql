-- ==============================================================================
-- Payment Service Database Migration 0003
-- Durable OTP issuance & reissuance timestamps per payer (`otp_issuances`)
-- supporting fail-closed Redis sliding-window rate-limit hydration across
-- Redis restarts or data loss.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS otp_issuances (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  payer_id uuid NOT NULL,
  generation integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_otp_issuances_payer_created_desc
  ON otp_issuances (payer_id, created_at DESC);
