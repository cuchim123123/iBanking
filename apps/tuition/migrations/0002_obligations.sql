CREATE TABLE obligations (
  id uuid PRIMARY KEY,
  mssv text NOT NULL UNIQUE,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  version text NOT NULL CHECK (version <> ''),
  status text NOT NULL CHECK (status IN ('OPEN', 'PAID')),
  tuition_version bigint NOT NULL DEFAULT 1 CHECK (tuition_version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
