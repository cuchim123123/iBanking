-- ==============================================================================
-- Reconciliation Service Database Migration 0002
-- Adds persistent high-watermark cursors, open discrepancy uniqueness guards,
-- resolution audit columns, and idempotent quarantine digest deduplication.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_cursors (
  stream_name text PRIMARY KEY,
  high_watermark text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE reconciliation_discrepancies
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_by text,
  ADD COLUMN IF NOT EXISTS resolution_note text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_reconciliation_discrepancy_type'
  ) THEN
    ALTER TABLE reconciliation_discrepancies
      ADD CONSTRAINT chk_reconciliation_discrepancy_type
      CHECK (
        discrepancy_type IN (
          'ACCOUNTING_LAG_ALERT',
          'ORPHAN_HOLD_ALERT',
          'UNRESOLVED_SETTLEMENT_MISMATCH',
          'AMOUNT_MISMATCH'
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reconciliation_open_discrepancy
  ON reconciliation_discrepancies (payment_id, discrepancy_type)
  WHERE resolved = false;

CREATE INDEX IF NOT EXISTS idx_reconciliation_pages_recorded_at
  ON reconciliation_pages (recorded_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_settlement_quarantine_digest
  ON settlement_quarantine (digest)
  WHERE digest IS NOT NULL;
