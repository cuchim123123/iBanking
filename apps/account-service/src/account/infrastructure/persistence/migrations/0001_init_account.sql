-- ==============================================================================
-- Account Service Database Migration
-- Database: account_db (Owned by account_user)
-- Strictly preserves Invariant INV-001: Balances nonnegative; active holds covered.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY,
  username text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  customer_id uuid UNIQUE NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  account_number text UNIQUE NOT NULL,
  role text NOT NULL DEFAULT 'PAYER' CHECK (role IN ('PAYER', 'TUITION_POSTING')),
  posted_balance_vnd bigint NOT NULL CHECK (posted_balance_vnd >= 0),
  reserved_vnd bigint NOT NULL DEFAULT 0 CHECK (reserved_vnd >= 0),
  currency text NOT NULL DEFAULT 'VND',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT check_balance_coverage CHECK (reserved_vnd <= posted_balance_vnd)
);

CREATE TABLE IF NOT EXISTS fund_reservations (
  id uuid PRIMARY KEY,              -- Equals payment_id
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS account_operations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payment_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('RESERVE', 'CAPTURE', 'RELEASE', 'CREDIT', 'DEBIT')),
  amount_vnd bigint NOT NULL,
  resulting_posted_vnd bigint NOT NULL,
  resulting_reserved_vnd bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id, payment_id, type)
);

CREATE TABLE IF NOT EXISTS account_outbox_events (
  id uuid PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  topic text NOT NULL,
  partition_key text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS consumer_inbox (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_name, event_id)
);

CREATE INDEX IF NOT EXISTS idx_accounts_customer_id ON accounts(customer_id);
CREATE INDEX IF NOT EXISTS idx_fund_reservations_account_id ON fund_reservations(account_id);
CREATE INDEX IF NOT EXISTS idx_fund_reservations_status ON fund_reservations(status);
CREATE INDEX IF NOT EXISTS idx_account_operations_account_id ON account_operations(account_id);
CREATE INDEX IF NOT EXISTS idx_account_outbox_events_occurred_at ON account_outbox_events(occurred_at);
