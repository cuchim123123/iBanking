-- Migration 0002: Index updated_at + mssv for incremental student snapshot reconciliation

CREATE INDEX IF NOT EXISTS idx_students_updated_at_mssv
  ON students (updated_at, mssv);
