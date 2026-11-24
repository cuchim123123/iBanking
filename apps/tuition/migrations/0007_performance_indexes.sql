-- Migration 0007: Performance indexes for tuition_db
-- Restore non-partial index on obligations(mssv) dropped by 0006, align work due index,
-- and index FK / JSONB obligation lookups.

CREATE INDEX IF NOT EXISTS idx_obligations_mssv_status_updated
  ON obligations (mssv, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_work_due_operation
  ON work (operation, next_attempt_at, id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_work_redrives_work_id
  ON work_redrives (work_id);

CREATE INDEX IF NOT EXISTS idx_confirmation_operations_obligation_id
  ON confirmation_operations (((request_envelope->>'obligationId')::uuid));
