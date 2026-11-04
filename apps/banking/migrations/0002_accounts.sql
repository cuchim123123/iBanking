CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  customer_id uuid UNIQUE REFERENCES customers(id),
  role text NOT NULL,
  posted_balance_vnd bigint NOT NULL,
  reserved_vnd bigint NOT NULL DEFAULT 0,
  CHECK (
    (role = 'PAYER' AND customer_id IS NOT NULL AND reserved_vnd BETWEEN 0 AND posted_balance_vnd)
    OR (role = 'TUITION_POSTING' AND customer_id IS NULL AND reserved_vnd = 0)
  )
);
