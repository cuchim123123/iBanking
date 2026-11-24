-- ==============================================================================
-- Payment Service Database Migration 0006
-- Clears stale active_command_id / command_dispatched_at / payload.lastCommandId
-- left on terminal COMPLETED/FAILED sagas from prior bug, aligns COMPLETED
-- POST_LEDGER/AWAITING_LEDGER_REPLY steps to FINALIZATION, and adds lookup index.
-- ==============================================================================

UPDATE payment_sagas
SET current_step = CASE
      WHEN status = 'COMPLETED' AND current_step IN ('POST_LEDGER', 'AWAITING_LEDGER_REPLY')
        THEN 'FINALIZATION'
      ELSE current_step
    END,
    active_command_id = NULL,
    command_dispatched_at = NULL,
    payload = payload - 'lastCommandId' - 'lastDispatchedAt'
WHERE status IN ('COMPLETED', 'FAILED')
  AND (
    active_command_id IS NOT NULL
    OR command_dispatched_at IS NOT NULL
    OR payload ? 'lastCommandId'
    OR payload ? 'lastDispatchedAt'
    OR (status = 'COMPLETED' AND current_step IN ('POST_LEDGER', 'AWAITING_LEDGER_REPLY'))
  );

CREATE INDEX IF NOT EXISTS idx_payments_obligation_payer_created
  ON payments (obligation_id, payer_id, created_at DESC);
