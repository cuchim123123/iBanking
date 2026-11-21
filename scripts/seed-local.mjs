import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';

const COMPOSE_FILE = 'compose.microservices.yaml';

function seed(service, user, db, sql) {
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE_FILE,
      'exec',
      '-T',
      service,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      user,
      '-d',
      db,
    ],
    { input: sql, stdio: ['pipe', 'inherit', 'inherit'], timeout: 30_000 },
  );
}

const salt = randomBytes(16);
const hash =
  'scrypt$' +
  salt.toString('hex') +
  '$' +
  scryptSync('local-tuition-demo', salt, 64).toString('hex');

seed(
  'banking-db',
  'account_user',
  'account_db',
  `
BEGIN;
INSERT INTO customers (id, username, password_hash, full_name, phone, email)
VALUES ('8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'demo', '${hash}', 'Demo Payer', '0000000000', 'payer@example.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO accounts (id, customer_id, account_number, role, posted_balance_vnd)
VALUES ('4c6fec81-dc9d-4491-bdcf-0a88946a28c9', '8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'VND-DEMO-0001', 'PAYER', 1000000)
ON CONFLICT (customer_id) DO UPDATE SET posted_balance_vnd = 1000000, reserved_vnd = 0;
COMMIT;
`,
);

seed(
  'student-db',
  'student_user',
  'student_db',
  `
BEGIN;
INSERT INTO students (mssv, full_name, faculty, enrollment_status, student_version)
VALUES
  ('DEMO001', 'Demo Student', 'Software Engineering', 'ACTIVE', 1),
  ('DEMO002', 'Student Without Tuition', 'Information Systems', 'ACTIVE', 1)
ON CONFLICT (mssv) DO NOTHING;
COMMIT;
`,
);

seed(
  'tuition-db',
  'tuition_user',
  'tuition_db',
  `
BEGIN;
INSERT INTO student_snapshots (mssv, full_name, faculty, enrollment_status, student_version)
VALUES
  ('DEMO001', 'Demo Student', 'Software Engineering', 'ACTIVE', 1),
  ('DEMO002', 'Student Without Tuition', 'Information Systems', 'ACTIVE', 1)
ON CONFLICT (mssv) DO NOTHING;

DELETE FROM confirmation_operations
WHERE export_position IS NULL
  AND request_envelope::text LIKE '%DEMO001%'
  AND NOT EXISTS (
    SELECT 1 FROM settlements s
    WHERE s.bank_id = confirmation_operations.bank_id
      AND s.payment_id = confirmation_operations.payment_id
  );
INSERT INTO obligations (id, mssv, amount_vnd, version, status, tuition_version)
VALUES ('fbf6a0bf-33ad-460a-938a-f348ae5f56f5', 'DEMO001', 800000, '1', 'OPEN', 1)
ON CONFLICT (mssv) DO UPDATE
  SET status = 'OPEN', tuition_version = 1, amount_vnd = 800000, version = '1'
  WHERE obligations.status = 'OPEN';
COMMIT;
`,
);
