-- ==============================================================================
-- Verification Service Database Migration 0004
-- Drops ephemeral OTP tables now owned by non-persistent in-memory Redis
-- (active challenges, encrypted delivery payloads, unused consumer inbox).
-- Preserves durable `otp_verifications` evidence & `otp_outbox_events` outbox.
-- ==============================================================================

DROP TABLE IF EXISTS otp_challenges;
DROP TABLE IF EXISTS otp_delivery_payloads;
DROP TABLE IF EXISTS consumer_inbox;
