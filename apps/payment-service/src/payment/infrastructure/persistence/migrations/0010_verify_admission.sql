-- Completed legacy VERIFY operations remain replayable without a claim or generation.
ALTER TABLE payment_operations
  ADD COLUMN verify_claim uuid,
  ADD COLUMN verify_generation integer CHECK (verify_generation > 0);
