import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { before, test } from 'node:test';
import {
  adminToken,
  bankingDb,
  compose,
  gateway,
  jsonRequest,
  universityDb,
  universityWeb,
  verifyFixture,
} from './support/release-compose.mjs';

const adminGateway = 'http://127.0.0.1:8081';
const tuition = 'http://127.0.0.1:3102';
const bankingOwners = [
  'account',
  'payment',
  'verification',
  'ledger',
  'notification',
  'reconciliation',
];
const embeddedMigrations = new Set(['payment', 'verification', 'ledger', 'notification']);

function migrationPath(owner) {
  if (owner === 'tuition') return 'apps/tuition/migrations';
  if (owner === 'student') return 'apps/student-management/migrations';
  const root = `apps/${owner}-service`;
  return embeddedMigrations.has(owner)
    ? `${root}/src/${owner}/infrastructure/persistence/migrations`
    : `${root}/migrations`;
}

before(verifyFixture);

test('all eight owners applied the repository migration inventory in independent databases', async () => {
  for (const owner of [...bankingOwners, 'tuition', 'student']) {
    const expected = (await readdir(migrationPath(owner)))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    const sql = 'SELECT name FROM schema_migrations ORDER BY name';
    const observed = bankingOwners.includes(owner)
      ? await bankingDb(owner + '_user', owner + '_db', sql)
      : await universityDb(owner, sql);
    assert.deepEqual(observed.split('\n'), expected, owner + ' migrations');
  }
  const identifiers = await Promise.all([
    bankingDb(
      'ibanking_admin',
      'ibanking_root',
      'SELECT system_identifier FROM pg_control_system()',
    ),
    universityDb('tuition', 'SELECT system_identifier FROM pg_control_system()'),
    universityDb('student', 'SELECT system_identifier FROM pg_control_system()'),
  ]);
  assert.equal(new Set(identifiers).size, 3);
});

test('Banking services connect only to their own business databases and have no PostgreSQL cluster role capabilities', async () => {
  const databases = bankingOwners.map((owner) => `'${owner}_db'`).join(',');
  const roles = bankingOwners.map((owner) => `'${owner}_user'`).join(',');
  const observed = await bankingDb(
    'ibanking_admin',
    'ibanking_root',
    `
    SELECT r.rolname, d.datname
    FROM pg_roles r CROSS JOIN pg_database d
    WHERE r.rolname IN (${roles}) AND d.datname IN (${databases})
      AND has_database_privilege(r.oid, d.oid, 'CONNECT')
    ORDER BY r.rolname, d.datname`,
  );
  assert.deepEqual(
    observed.split('\n'),
    bankingOwners.toSorted().map((owner) => `${owner}_user|${owner}_db`),
  );
  const privileged = await bankingDb(
    'ibanking_admin',
    'ibanking_root',
    `
    SELECT rolname FROM pg_roles
    WHERE rolname IN (${roles}) AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)`,
  );
  assert.equal(privileged, '');
});

test('local route boundaries and documented authentication match the running deployment', async () => {
  const authz = [
    [gateway, '/api/v1/wallet', 401],
    [gateway, '/api/v1/payments', 401],
    [gateway, '/api/admin/v1/accounts', 404],
    [gateway, '/api/v1/reconciliation/status', 404],
    [adminGateway, '/api/admin/v1/accounts', 401],
    [adminGateway, '/api/v1/reconciliation/status', 401],
    [universityWeb, '/student-admin/students?limit=1', 401],
    [universityWeb, '/tuition-admin/obligations', 401],
    [tuition, '/v1/students/DEMO001/tuition', 401],
  ];
  for (const [base, route, expected] of authz) await jsonRequest(base, route, { expected });
  await jsonRequest(adminGateway, '/api/v1/reconciliation/status', { token: adminToken });
  const students = await jsonRequest(universityWeb, '/student-admin/students?limit=1', {
    token: adminToken,
  });
  assert.equal(students.items.length, 1);
  assert.ok(Object.hasOwn(students, 'nextCursor'));
  const { items: obligations } = await jsonRequest(universityWeb, '/tuition-admin/obligations', {
    token: adminToken,
  });
  assert.ok(obligations.some(({ obligation }) => obligation?.obligationId && obligation.version));

  // Inspect the resolved config in memory. It includes interpolated fixture credentials.
  const { services } = JSON.parse(await compose('config', '--format', 'json'));
  assert.equal(services['partner-gateway'].ports?.length ?? 0, 0);
  assert.equal(services.student.ports?.length ?? 0, 0);
  const networkNames = (service) => Object.keys(services[service].networks);
  assert.ok(
    !networkNames('tuition').some((network) => networkNames('payment-service').includes(network)),
  );
  assert.ok(
    networkNames('partner-gateway').some((network) => networkNames('tuition').includes(network)),
  );
  assert.ok(
    networkNames('partner-gateway').some((network) =>
      networkNames('payment-service').includes(network),
    ),
  );
});

test('the shipping OpenAPI describes exercised versioned routes and resolves local references', async () => {
  const cases = {
    'openapi.yaml': [
      ['/api/v1/payments', 'post'],
      ['/api/v1/payments', 'get'],
      ['/api/v1/payments/{paymentId}', 'get'],
      ['/api/v1/payments/{paymentId}/otp/reissue', 'post'],
      ['/api/v1/payments/{paymentId}/timeline', 'get'],
    ],
    'university-openapi.yaml': [
      ['/v1/students/{mssv}/tuition', 'get'],
      ['/v1/admin/students/{mssv}/obligation', 'put'],
      ['/v1/admin/student-snapshots/reconcile', 'post'],
    ],
    'student-openapi.yaml': [
      ['/v1/admin/students', 'get'],
      ['/v1/students', 'get'],
    ],
    'banking-callback-openapi.yaml': [['/internal/v1/university/tuition-outcomes', 'post']],
  };
  for (const [file, paths] of Object.entries(cases)) {
    const api = JSON.parse(await readFile(new URL('../docs/' + file, import.meta.url), 'utf8'));
    for (const [route, method] of paths)
      assert.ok(api.paths[route]?.[method], file + ' ' + method + ' ' + route);
    function verifyReferences(node) {
      if (!node || typeof node !== 'object') return;
      assert.ok(!Object.hasOwn(node, ''), file + ' contains an empty OpenAPI keyword');
      if (node.$ref?.startsWith('#/')) {
        const target = node.$ref
          .slice(2)
          .split('/')
          .reduce((value, part) => value?.[part], api);
        assert.ok(target, file + ' ' + node.$ref);
      }
      Object.values(node).forEach(verifyReferences);
    }
    verifyReferences(api);
  }
});
