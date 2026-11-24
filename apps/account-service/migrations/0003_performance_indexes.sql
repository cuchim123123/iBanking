-- Migration 0003: Remove redundant and low-cardinality indexes on account_db
-- idx_account_operations_account_id is a redundant prefix of UNIQUE (account_id, payment_id, type)
-- idx_fund_reservations_status is an unused 3-value low-cardinality index

DROP INDEX IF EXISTS idx_account_operations_account_id;
DROP INDEX IF EXISTS idx_fund_reservations_status;
