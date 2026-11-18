CREATE TABLE IF NOT EXISTS otp_challenges (
  id uuid PRIMARY KEY,
  payment_id uuid UNIQUE NOT NULL,
  payer_id uuid NOT NULL,
  fingerprint bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CONSUMED', 'LOCKED', 'EXPIRED')),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT check_otp_ttl CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);

CREATE UNIQUE INDEX IF NOT EXISTS otp_active_code ON otp_challenges (fingerprint) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS otp_verifications (
  payment_id uuid PRIMARY KEY,
  code_hash bytea NOT NULL,
  result text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS otp_outbox_events (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS otp_delivery_payloads (
  payment_id uuid PRIMARY KEY,
  recipient_email text NOT NULL,
  encrypted_otp bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);
