CREATE TABLE students (
  mssv text PRIMARY KEY,
  full_name text NOT NULL,
  faculty text NOT NULL DEFAULT 'General Studies',
  enrollment_status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (enrollment_status IN ('ACTIVE', 'SUSPENDED', 'GRADUATED', 'WITHDRAWN')),
  student_version bigint NOT NULL DEFAULT 1 CHECK (student_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX students_status_idx ON students (enrollment_status, mssv);
