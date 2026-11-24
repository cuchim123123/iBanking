-- ==============================================================================
-- Account Service Database Migration 0005
-- Authoritative per-customer monotonic sequence counter for Account & Customer
-- domain events (`account_outbox_events`), eliminating hardcoded `payerSeq: '1'`.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS account_watermarks (
  customer_id uuid PRIMARY KEY,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
