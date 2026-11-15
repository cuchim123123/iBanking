CREATE TABLE otp_outbox (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  operation text NOT NULL CHECK (operation = 'OTP_EMAIL'),
  status text NOT NULL CHECK (status IN ('PENDING', 'DONE', 'STALLED')),
  encrypted_otp bytea,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until timestamptz,
  claim_token uuid,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (status <> 'DONE' OR encrypted_otp IS NULL)
);
CREATE INDEX otp_outbox_pending ON otp_outbox (next_attempt_at, id) WHERE status = 'PENDING';
CREATE INDEX otp_outbox_stalled ON otp_outbox (next_attempt_at, id) WHERE status = 'STALLED';
