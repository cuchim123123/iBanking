-- Migration 0004: Performance index alignment for payment_db
-- Align partial runnable-saga index with ORDER BY next_attempt_at ASC, id ASC
-- Add FK indexes on otp_issuances(payment_id) and university_inbox(payment_id)
-- Drop redundant/unused indexes on payments

DROP INDEX IF EXISTS idx_payment_sagas_status_next;
CREATE INDEX IF NOT EXISTS idx_payment_sagas_runnable
  ON payment_sagas (next_attempt_at, id)
  WHERE status IN ('RUNNING', 'COMPENSATING');

CREATE INDEX IF NOT EXISTS idx_otp_issuances_payment_id
  ON otp_issuances (payment_id);

CREATE INDEX IF NOT EXISTS idx_university_inbox_payment_id
  ON university_inbox (payment_id);

DROP INDEX IF EXISTS idx_payments_payer_id;
DROP INDEX IF EXISTS idx_payments_status;
