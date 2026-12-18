CREATE INDEX IF NOT EXISTS idx_payments_payer_history_cursor
  ON payments (payer_id, COALESCE(completed_at, created_at) DESC, id DESC);
