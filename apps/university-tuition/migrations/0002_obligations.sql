CREATE TABLE obligations (
  id uuid PRIMARY KEY,
  mssv text NOT NULL UNIQUE REFERENCES students(mssv),
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  version text NOT NULL CHECK (version <> ''),
  status text NOT NULL CHECK (status IN ('OPEN', 'PAID'))
);
