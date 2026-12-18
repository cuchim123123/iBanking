CREATE TABLE otp_challenge_heads (
  payment_id uuid PRIMARY KEY,
  challenge_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  expires_at timestamptz NOT NULL,
  fingerprint_hex text,
  issue_key text,
  prior_codes jsonb NOT NULL DEFAULT '[]'::jsonb
);

-- Carry forward the latest durably published challenge from the v1 outbox.
-- A missing legacy record remains unbound. An acknowledged verification stays in otp_verifications.
INSERT INTO otp_challenge_heads (payment_id, challenge_id, generation, expires_at)
SELECT DISTINCT ON (payment_id) payment_id, challenge_id, generation, expires_at
FROM (
  SELECT CASE WHEN pg_input_is_valid(payload->'payload'->>'paymentId', 'uuid')
           THEN (payload->'payload'->>'paymentId')::uuid END AS payment_id,
         CASE WHEN pg_input_is_valid(payload->'payload'->>'challengeId', 'uuid')
           THEN (payload->'payload'->>'challengeId')::uuid END AS challenge_id,
         CASE WHEN pg_input_is_valid(payload->>'aggregateVersion', 'integer')
           THEN (payload->>'aggregateVersion')::integer END AS generation,
         CASE WHEN pg_input_is_valid(payload->'payload'->>'expiresAt', 'timestamp with time zone')
           THEN (payload->'payload'->>'expiresAt')::timestamptz END AS expires_at,
         occurred_at, id
  FROM otp_outbox_events
  WHERE event_type = 'banking.email.otp-requested.v1'
) legacy
WHERE payment_id IS NOT NULL AND challenge_id IS NOT NULL AND generation > 0 AND expires_at IS NOT NULL
ORDER BY payment_id, generation DESC, occurred_at DESC, id DESC;
