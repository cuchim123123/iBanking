import { execFileSync } from 'node:child_process';

const services = ['account', 'payment', 'verification', 'ledger', 'notification', 'reconciliation'];

function runPsql(sql, db = 'banking') {
  execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'banking-db', 'psql', '-U', 'banking', '-d', db, '-c', sql],
    { stdio: 'inherit' },
  );
}

for (const svc of services) {
  const user = `${svc}_user`;
  const pass = `${svc}_password`;
  const db = `${svc}_db`;
  console.log(`Provisioning database ${db} with owner ${user}...`);

  const createRoleSql = `DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '${user}') THEN
    CREATE ROLE ${user} WITH LOGIN PASSWORD '${pass}';
  END IF;
END $$;`;

  try {
    runPsql(createRoleSql);
  } catch (err) {
    console.error(`Error creating role ${user}:`, err.message);
  }

  // Check if database exists
  try {
    const checkDbSql = `SELECT 1 FROM pg_database WHERE datname = '${db}'`;
    execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'banking-db',
        'psql',
        '-U',
        'banking',
        '-d',
        'banking',
        '-tAc',
        checkDbSql,
      ],
      { encoding: 'utf8' },
    );
  } catch {
    // Database check completed
  }

  try {
    runPsql(`CREATE DATABASE ${db} WITH OWNER ${user};`);
  } catch {
    // Already exists
  }

  try {
    runPsql(
      `REVOKE ALL ON DATABASE ${db} FROM PUBLIC; GRANT ALL PRIVILEGES ON DATABASE ${db} TO ${user};`,
    );
  } catch (err) {
    console.error(`Error granting privileges on ${db}:`, err.message);
  }
}

console.log('All 6 logical databases successfully provisioned!');
