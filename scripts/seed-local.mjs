import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';

function seed(service, sql) {
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      service,
      'sh',
      '-c',
      'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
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
const nowUs = new Date().toISOString().replace('Z', '000Z');

seed(
  'banking-db',
  `
BEGIN;
INSERT INTO customers (id, username, password_hash, full_name, phone, email)
VALUES ('8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'demo', '${hash}', 'Demo Payer', '0000000000', 'payer@example.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO accounts (id, customer_id, role, posted_balance_vnd)
VALUES ('4c6fec81-dc9d-4491-bdcf-0a88946a28c9', '8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'PAYER', 1000000)
ON CONFLICT (customer_id) DO NOTHING;
COMMIT;
`,
);

seed(
  'student-db',
  `
BEGIN;
INSERT INTO students (mssv, full_name, faculty, enrollment_status, student_version)
VALUES
  ('DEMO001', 'Demo Student', 'Software Engineering', 'ACTIVE', 1),
  ('DEMO002', 'Student Without Tuition', 'Information Systems', 'ACTIVE', 1)
ON CONFLICT (mssv) DO NOTHING;

INSERT INTO outbox_events (id, aggregate_type, aggregate_id, aggregate_version, event_type, topic, partition_key, payload)
VALUES
  (
    '10000000-0000-4000-8000-000000000001',
    'Student',
    'DEMO001',
    1,
    'student.registered.v1',
    'student.profile.events.v1',
    'DEMO001',
    jsonb_build_object(
      'eventId', '10000000-0000-4000-8000-000000000001',
      'schemaVersion', 1,
      'eventType', 'student.registered.v1',
      'aggregateType', 'Student',
      'aggregateId', 'DEMO001',
      'aggregateVersion', 1,
      'occurredAtUs', '${nowUs}',
      'payload', jsonb_build_object(
        'mssv', 'DEMO001',
        'fullName', 'Demo Student',
        'faculty', 'Software Engineering',
        'enrollmentStatus', 'ACTIVE',
        'studentVersion', 1,
        'updatedAt', '${nowUs}'
      )
    )
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    'Student',
    'DEMO002',
    1,
    'student.registered.v1',
    'student.profile.events.v1',
    'DEMO002',
    jsonb_build_object(
      'eventId', '10000000-0000-4000-8000-000000000002',
      'schemaVersion', 1,
      'eventType', 'student.registered.v1',
      'aggregateType', 'Student',
      'aggregateId', 'DEMO002',
      'aggregateVersion', 1,
      'occurredAtUs', '${nowUs}',
      'payload', jsonb_build_object(
        'mssv', 'DEMO002',
        'fullName', 'Student Without Tuition',
        'faculty', 'Information Systems',
        'enrollmentStatus', 'ACTIVE',
        'studentVersion', 1,
        'updatedAt', '${nowUs}'
      )
    )
  )
ON CONFLICT (aggregate_type, aggregate_id, aggregate_version, event_type) DO NOTHING;
COMMIT;
`,
);

seed(
  'tuition-db',
  `
BEGIN;
INSERT INTO student_snapshots (mssv, full_name, faculty, enrollment_status, student_version)
VALUES
  ('DEMO001', 'Demo Student', 'Software Engineering', 'ACTIVE', 1),
  ('DEMO002', 'Student Without Tuition', 'Information Systems', 'ACTIVE', 1)
ON CONFLICT (mssv) DO NOTHING;

INSERT INTO obligations (id, mssv, amount_vnd, version, status, tuition_version)
VALUES ('fbf6a0bf-33ad-460a-938a-f348ae5f56f5', 'DEMO001', 800000, '1', 'OPEN', 1)
ON CONFLICT (mssv) DO NOTHING;

INSERT INTO outbox_events (id, aggregate_type, aggregate_id, aggregate_version, event_type, topic, partition_key, payload)
VALUES (
  '20000000-0000-4000-8000-000000000001',
  'TuitionObligation',
  'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
  1,
  'tuition.obligation.issued.v1',
  'tuition.obligation.events.v1',
  'DEMO001',
  jsonb_build_object(
    'eventId', '20000000-0000-4000-8000-000000000001',
    'schemaVersion', 1,
    'eventType', 'tuition.obligation.issued.v1',
    'aggregateType', 'TuitionObligation',
    'aggregateId', 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
    'aggregateVersion', 1,
    'occurredAtUs', '${nowUs}',
    'payload', jsonb_build_object(
      'obligationId', 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
      'mssv', 'DEMO001',
      'amountVnd', '800000',
      'version', '1',
      'status', 'OPEN',
      'tuitionVersion', 1,
      'updatedAt', '${nowUs}'
    )
  )
)
ON CONFLICT (aggregate_type, aggregate_id, aggregate_version, event_type) DO NOTHING;
COMMIT;
`,
);
