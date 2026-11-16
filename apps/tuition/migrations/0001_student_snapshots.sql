CREATE TABLE student_snapshots (
  mssv text PRIMARY KEY,
  full_name text NOT NULL,
  faculty text NOT NULL DEFAULT 'General Studies',
  enrollment_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (enrollment_status IN ('ACTIVE', 'SUSPENDED', 'GRADUATED', 'WITHDRAWN')),
  student_version bigint NOT NULL DEFAULT 1 CHECK (student_version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
