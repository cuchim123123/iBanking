-- ==============================================================================
-- Verification Service Database Migration 0003
-- Adds lease_until to otp_delivery_payloads so crashed workers or transient
-- SMTP failures can safely reclaim active OTP delivery payloads until expiry.
-- ==============================================================================

ALTER TABLE otp_delivery_payloads
  ADD COLUMN IF NOT EXISTS lease_until timestamptz;
