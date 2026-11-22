-- ==============================================================================
-- Tuition Service Database Migration 0006
-- Allow multiple historical settled obligations per student while enforcing
-- at most one active OPEN obligation per student.
-- ==============================================================================

ALTER TABLE obligations DROP CONSTRAINT IF EXISTS obligations_mssv_key;
CREATE UNIQUE INDEX IF NOT EXISTS obligations_open_mssv ON obligations (mssv) WHERE status = 'OPEN';
