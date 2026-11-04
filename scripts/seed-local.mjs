import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';

function seed(service, sql) {
  execFileSync('docker', [
    'compose', 'exec', '-T', service, 'sh', '-c',
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
  ], { input: sql, stdio: ['pipe', 'inherit', 'inherit'], timeout: 30_000 });
}

const salt = randomBytes(16);
const hash = 'scrypt$' + salt.toString('hex') + '$' + scryptSync('local-tuition-demo', salt, 64).toString('hex');

seed('banking-db', `
BEGIN;
INSERT INTO customers (id, username, password_hash, full_name, phone, email)
VALUES ('8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'demo', '${hash}', 'Demo Payer', '0000000000', 'payer@example.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO accounts (id, customer_id, role, posted_balance_vnd)
VALUES ('4c6fec81-dc9d-4491-bdcf-0a88946a28c9', '8ac7c32e-5440-4fb9-afd3-e6b6f494186a', 'PAYER', 1000000)
ON CONFLICT (customer_id) DO NOTHING;
COMMIT;
`);

seed('university-db', `
BEGIN;
INSERT INTO students (mssv, full_name)
VALUES ('DEMO001', 'Demo Student'), ('DEMO002', 'Student Without Tuition')
ON CONFLICT (mssv) DO NOTHING;
INSERT INTO obligations (id, mssv, amount_vnd, version, status)
VALUES ('fbf6a0bf-33ad-460a-938a-f348ae5f56f5', 'DEMO001', 800000, '1', 'OPEN')
ON CONFLICT (mssv) DO NOTHING;
COMMIT;
`);
