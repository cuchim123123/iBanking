CREATE TABLE confirmation_operations (
  bank_id text NOT NULL,
  payment_id uuid NOT NULL,
  fingerprint text NOT NULL,
  accept_until timestamptz NOT NULL,
  request_envelope jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('QUEUED', 'ACCEPTED', 'REJECTED', 'CLOSED')),
  result jsonb,
  CHECK ((outcome = 'QUEUED') = (result IS NULL)),
  PRIMARY KEY (bank_id, payment_id)
);
CREATE TABLE settlements (
  id uuid PRIMARY KEY,
  obligation_id uuid NOT NULL UNIQUE REFERENCES obligations(id),
  bank_id text NOT NULL,
  payment_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL,
  UNIQUE (bank_id, payment_id),
  FOREIGN KEY (bank_id, payment_id) REFERENCES confirmation_operations(bank_id, payment_id)
);
CREATE TABLE work (
  id uuid PRIMARY KEY,
  bank_id text NOT NULL,
  payment_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('DECIDE', 'CALLBACK')),
  status text NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  claim_token uuid,
  UNIQUE (bank_id, payment_id, operation),
  FOREIGN KEY (bank_id, payment_id) REFERENCES confirmation_operations(bank_id, payment_id)
);
CREATE INDEX university_work_due ON work (next_attempt_at) WHERE status = 'PENDING';
