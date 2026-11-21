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

console.log('Applying database migrations across all 6 logical Banking databases...');

for (const m of migrations) {
  const files = readdirSync(m.dir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  for (const file of files) {
    const filePath = join(m.dir, file);
    console.log(`Migrating ${m.db} using ${filePath}...`);
    const sql = readFileSync(filePath, 'utf8');

    execFileSync(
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
        '-U',
        m.user,
        '-d',
        m.db,
      ],
      { input: sql, stdio: ['pipe', 'inherit', 'inherit'] },
    );
  }
  console.log(`Successfully migrated ${m.db}.`);
}

console.log('All 6 logical Banking databases successfully migrated!');
