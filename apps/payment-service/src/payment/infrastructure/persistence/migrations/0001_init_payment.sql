-- ==============================================================================
-- Payment Service Database Migration
-- Database: payment_db (Owned by payment_user)
-- Enforces Invariant INV-002: At most one settlement per canonical tuition debt.
-- Supports Durable Saga Orchestration with lease fencing and step auditing.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  payer_id uuid NOT NULL,
  account_id uuid NOT NULL,
  obligation_id uuid NOT NULL,
  obligation_version text NOT NULL,
  student_id text,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  terms_version text NOT NULL,
  recipient_email text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING_OTP', 'PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED', 'FAILED', 'EXPIRED')),
  failure_code text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  dispatch_permitted_at timestamptz,
  accept_until timestamptz,
  request_envelope jsonb,
  request_fingerprint text,
  outcome_evidence jsonb
);

CREATE TABLE IF NOT EXISTS obligation_guards (
  obligation_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id) ON DELETE CASCADE,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS payment_sagas (
  id uuid PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  current_step text NOT NULL,
  status text NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'COMPENSATING')),
  claim_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  payload jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS payment_saga_steps (
  saga_id uuid NOT NULL REFERENCES payment_sagas(id) ON DELETE CASCADE,
  step_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'EXECUTED', 'COMPENSATED', 'FAILED')),
  result jsonb,
  executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (saga_id, step_name)
);

CREATE TABLE IF NOT EXISTS payment_operations (
  payer_id uuid NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  fingerprint bytea NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (payer_id, operation, key)
);

CREATE TABLE IF NOT EXISTS university_inbox (
  event_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  evidence jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS settlement_quarantine (
  digest text PRIMARY KEY,
  payment_id uuid NOT NULL,
  source text NOT NULL,
  reason text NOT NULL,
  event_id uuid,
  evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS payment_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL,
  payer_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  correlation_id uuid,
  causation_id uuid,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (aggregate_type, aggregate_id, aggregate_version, event_type)
);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);

CREATE INDEX IF NOT EXISTS idx_payments_payer_id ON payments(payer_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_payment_sagas_status_next ON payment_sagas(status, next_attempt_at) WHERE status IN ('RUNNING', 'COMPENSATING');
CREATE INDEX IF NOT EXISTS idx_payment_outbox_events_occurred_at ON payment_outbox_events(occurred_at);
