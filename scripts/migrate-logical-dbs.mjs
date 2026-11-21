import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const migrations = [
  {
    db: 'account_db',
    user: 'account_user',
    file: 'apps/account-service/migrations/0001_init_account.sql',
  },
  {
    db: 'payment_db',
    user: 'payment_user',
    file: 'apps/payment-service/src/payment/infrastructure/persistence/migrations/0001_init_payment.sql',
  },
  {
    db: 'verification_db',
    user: 'verification_user',
    file: 'apps/verification-service/src/verification/infrastructure/persistence/migrations/0001_init_verification.sql',
  },
  {
    db: 'ledger_db',
    user: 'ledger_user',
    file: 'apps/ledger-service/src/ledger/infrastructure/persistence/migrations/0001_init_ledger.sql',
  },
  {
    db: 'notification_db',
    user: 'notification_user',
    file: 'apps/notification-service/src/notification/infrastructure/persistence/migrations/0001_init_notification.sql',
  },
  {
    db: 'reconciliation_db',
    user: 'reconciliation_user',
    file: 'apps/reconciliation-service/migrations/0001_init_reconciliation.sql',
  },
];

console.log('Applying database migrations across all 6 logical Banking databases...');

for (const m of migrations) {
  console.log(`Migrating ${m.db} using ${m.file}...`);
  const sql = readFileSync(m.file, 'utf8');

  execFileSync(
    'docker',
    [
      'compose',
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
  console.log(`Successfully migrated ${m.db}.`);
}

console.log('All 6 logical Banking databases successfully migrated!');
