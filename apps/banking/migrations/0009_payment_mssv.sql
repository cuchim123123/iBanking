ALTER TABLE payments ADD COLUMN IF NOT EXISTS mssv text;

CREATE INDEX IF NOT EXISTS payments_mssv_completed_idx
  ON payments (mssv, completed_at DESC, id DESC)
  WHERE mssv IS NOT NULL;

ALTER TABLE outbox_events ALTER COLUMN payer_seq DROP NOT NULL;
