import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const migrations = [
  {
    db: 'account_db',
    user: 'account_user',
    dir: 'apps/account-service/migrations',
  },
  {
    db: 'payment_db',
    user: 'payment_user',
    dir: 'apps/payment-service/src/payment/infrastructure/persistence/migrations',
  },
  {
    db: 'verification_db',
    user: 'verification_user',
    dir: 'apps/verification-service/src/verification/infrastructure/persistence/migrations',
  },
  {
    db: 'ledger_db',
    user: 'ledger_user',
    dir: 'apps/ledger-service/src/ledger/infrastructure/persistence/migrations',
  },
  {
    db: 'notification_db',
    user: 'notification_user',
    dir: 'apps/notification-service/src/notification/infrastructure/persistence/migrations',
  },
  {
    db: 'reconciliation_db',
    user: 'reconciliation_user',
    dir: 'apps/reconciliation-service/migrations',
  },
];

function execPsql(db, user, sql) {
  return execFileSync(
    'docker',
    [
      'compose',
      '-f',
      'compose.microservices.yaml',
      'exec',
      '-T',
      'banking-db',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-tA',
      '-U',
      user,
      '-d',
      db,
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] },
  );
}

console.log('Applying database migrations across all 6 logical Banking databases...');

for (const m of migrations) {
  execPsql(m.db, m.user, 'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY);');
  const appliedRaw = execPsql(m.db, m.user, 'SELECT name FROM schema_migrations;');
  const applied = new Set(
    appliedRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );

  const files = readdirSync(m.dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort((a, b) => a.localeCompare(b));

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`Skipping already applied ${m.db} migration ${file}`);
      continue;
    }
    const filePath = join(m.dir, file);
    console.log(`Migrating ${m.db} using ${filePath}...`);
    const sql = readFileSync(filePath, 'utf8');
    const escapedName = file.replace(/'/g, "''");
    const transactionalSql = `BEGIN;\n${sql}\nINSERT INTO schema_migrations (name) VALUES ('${escapedName}') ON CONFLICT (name) DO NOTHING;\nCOMMIT;\n`;
    execPsql(m.db, m.user, transactionalSql);
  }
  console.log(`Successfully migrated ${m.db}.`);
}

console.log('All 6 logical Banking databases successfully migrated!');
