ALTER TABLE payments
  ADD COLUMN dispatch_permitted_at timestamptz,
  ADD COLUMN accept_until timestamptz,
  ADD COLUMN request_envelope text,
  ADD COLUMN request_fingerprint text,
  ADD COLUMN outcome_evidence jsonb;

CREATE TABLE obligation_guards (
  obligation_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id)
);
CREATE TABLE holds (
  payment_id uuid PRIMARY KEY REFERENCES payments(id),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz
);
CREATE TABLE journals (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  operation text NOT NULL CHECK (operation = 'CAPTURE'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE journal_entries (
  journal_id uuid NOT NULL REFERENCES journals(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  signed_amount_vnd bigint NOT NULL CHECK (signed_amount_vnd <> 0),
  PRIMARY KEY (journal_id, account_id)
);
CREATE UNIQUE INDEX one_tuition_posting_account ON accounts (role) WHERE role = 'TUITION_POSTING';
INSERT INTO accounts (id, role, posted_balance_vnd) VALUES (gen_random_uuid(), 'TUITION_POSTING', 0);

CREATE TABLE university_inbox (
  event_id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  evidence jsonb NOT NULL
);
CREATE INDEX outbox_due ON outbox (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX payment_posted_history ON payments (account_id, completed_at DESC, id DESC) WHERE status = 'SUCCEEDED';

-- Capture writes the customer debit and both journal legs as one database operation.
CREATE FUNCTION post_tuition_capture(target_payment uuid, target_journal uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  payer_account uuid;
  posting_account uuid;
  amount bigint;
BEGIN
  SELECT p.account_id, h.amount_vnd INTO STRICT payer_account, amount
  FROM payments p JOIN holds h ON h.payment_id = p.id
  WHERE p.id = target_payment AND p.status = 'AWAITING_UNIVERSITY' AND h.status = 'ACTIVE'
  FOR UPDATE OF p, h;

  SELECT id INTO STRICT posting_account FROM accounts WHERE role = 'TUITION_POSTING';
  UPDATE accounts SET posted_balance_vnd = posted_balance_vnd - amount, reserved_vnd = reserved_vnd - amount
  WHERE id = payer_account AND role = 'PAYER' AND reserved_vnd >= amount;
  IF NOT FOUND THEN RAISE EXCEPTION 'Capture has no covered hold'; END IF;

  INSERT INTO journals (id, payment_id, operation) VALUES (target_journal, target_payment, 'CAPTURE');
  INSERT INTO journal_entries (journal_id, account_id, signed_amount_vnd)
  VALUES (target_journal, payer_account, -amount), (target_journal, posting_account, amount);
END;
$$;
