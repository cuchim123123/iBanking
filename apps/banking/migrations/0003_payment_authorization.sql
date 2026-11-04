CREATE TABLE payments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  obligation_id uuid NOT NULL,
  obligation_version text NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  terms_version text NOT NULL,
  recipient_email text NOT NULL,
  otp_delivery_status text NOT NULL CHECK (otp_delivery_status IN ('REQUESTED', 'ACCEPTED_BY_SMTP', 'FAILED', 'UNKNOWN')),
  status text NOT NULL CHECK (status IN ('PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED', 'FAILED', 'EXPIRED')),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz
);
CREATE INDEX payments_account_created ON payments (account_id, created_at DESC);

CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  fingerprint bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'LOCKED', 'EXPIRED')),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);
CREATE UNIQUE INDEX otp_active_code ON otp_challenges (fingerprint) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX otp_active_payment ON otp_challenges (payment_id) WHERE status = 'ACTIVE';

CREATE TABLE operations (
  payer_id uuid NOT NULL REFERENCES customers(id),
  operation text NOT NULL,
  key text NOT NULL,
  fingerprint bytea NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (payer_id, operation, key)
);

CREATE TABLE outbox (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  operation text NOT NULL,
  status text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until timestamptz,
  claim_token uuid,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (payment_id, operation)
);
