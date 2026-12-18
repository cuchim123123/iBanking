ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS beneficiary_name text
    CHECK (char_length(beneficiary_name) BETWEEN 1 AND 128 AND btrim(beneficiary_name) = beneficiary_name);
