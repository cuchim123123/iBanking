import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

function compose(...args) {
  return execFileSync('docker', ['compose', '--env-file', '.env', ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

function endpoint(service, name) {
  const config = JSON.parse(compose('config', '--format', 'json'));
  const [{ target }] = config.services[service].ports;
  return new URL(name, 'http://' + compose('port', service, String(target)));
}

function sql(service, query) {
  return compose('exec', '-T', service, 'sh', '-c',
    'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"',
    'psql', query);
}

async function request(service, path) {
  return fetch(endpoint(service, path), { headers: { connection: 'close' }, signal: AbortSignal.timeout(5000) });
}

test('each API is ready and Banking can reach University through HTTP', async () => {
  for (const [service, path] of [
    ['banking', '/health/ready'],
    ['university', '/health/ready'],
    ['banking', '/health/university'],
    ['web', '/health/university'],
  ]) {
    const response = await request(service, path);
    assert.equal(response.status, 200, service + path);
    assert.deepEqual(await response.json(), { status: 'ok' });
  }
});

test('independent PostgreSQL databases contain only their own initial migrations', () => {
  const tables = "SELECT coalesce(to_regclass('customers')::text, '-') || ':' || coalesce(to_regclass('students')::text, '-')";
  assert.equal(sql('banking-db', tables), 'customers:-');
  assert.equal(sql('university-db', tables), '-:students');
  assert.equal(sql('banking-db', 'SELECT name FROM schema_migrations ORDER BY name'), '0001_customers.sql' + String.fromCharCode(10) + '0002_accounts.sql');
  assert.equal(sql('university-db', 'SELECT name FROM schema_migrations ORDER BY name'), '0001_students.sql' + String.fromCharCode(10) + '0002_obligations.sql');
});

test('web shell and Mailpit are reachable', async () => {
  const web = await request('web', '/');
  assert.equal(web.status, 200);
  assert.match(await web.text(), /iBanking Tuition Payment/);
  const mailpit = await request('mailpit', '/readyz');
  assert.equal(mailpit.status, 200);
  await mailpit.text();
});

test('Banking stays ready when University is down and recovers after restart', async () => {
  compose('stop', 'university');
  try {
    const local = await request('banking', '/health/ready');
    const remote = await request('banking', '/health/university');
    assert.equal(local.status, 200);
    assert.equal(remote.status, 503);
    await Promise.all([local.text(), remote.text()]);
  } finally {
    compose('up', '-d', '--wait', '--wait-timeout', '20', 'university');
  }
  const recovered = await request('banking', '/health/university');
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { status: 'ok' });
  assert.equal(sql('university-db', 'SELECT count(*) FROM schema_migrations'), '2');
});

test('seeded login, account reads and authoritative tuition lookup work through the web proxy', async () => {
  async function api(path, options = {}) {
    return fetch(endpoint('web', '/api/v1' + path), {
      ...options, headers: { connection: 'close', ...options.headers },
      signal: AbortSignal.timeout(5000),
    });
  }

  function login(username, password) {
    return api('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  }

  const unauthorized = await api('/me');
  assert.equal(unauthorized.status, 401);
  assert.equal((await unauthorized.json()).error.code, 'UNAUTHENTICATED');

  for (const username of ['demo', 'unknown']) {
    const rejected = await login(username, 'incorrect');
    assert.equal(rejected.status, 401);
    assert.equal((await rejected.json()).error.code, 'INVALID_CREDENTIALS');
  }

  const successful = await login('demo', 'local-tuition-demo');
  assert.equal(successful.status, 200);
  const { accessToken, tokenType, expiresInSeconds } = await successful.json();
  assert.equal(tokenType, 'Bearer');
  assert.ok(expiresInSeconds > 0);
  const options = { headers: { authorization: 'Bearer ' + accessToken } };
  const forged = await api('/wallet', { headers: { authorization: 'Bearer ' + accessToken + 'X' } });
  assert.equal(forged.status, 401);
  await forged.json();

  const profile = await api('/me', options);
  assert.equal(profile.status, 200);
  assert.deepEqual(await profile.json(), {
    fullName: 'Demo Payer', email: 'payer@example.test', phone: '0000000000',
  });

  const balance = await api('/wallet', options);
  assert.equal(balance.status, 200);
  assert.deepEqual(await balance.json(), {
    postedBalanceVnd: '1000000', availableBalanceVnd: '1000000',
  });

  const tuition = await api('/students/DEMO001/tuition', options);
  assert.equal(tuition.status, 200);
  assert.deepEqual(await tuition.json(), {
    student: { studentId: 'DEMO001', fullName: 'Demo Student' },
    invoice: { invoiceId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5', amountVnd: '800000', status: 'UNPAID' },
  });

  for (const [id, code] of [['missing', 'STUDENT_NOT_FOUND'], ['DEMO002', 'OBLIGATION_NOT_FOUND']]) {
    const absent = await api('/students/' + id + '/tuition', options);
    assert.equal(absent.status, 404);
    assert.equal((await absent.json()).error.code, code);
  }

  const direct = await request('university', '/v1/students/DEMO001/tuition');
  assert.equal(direct.status, 401);
  assert.equal((await direct.json()).code, 'UNAUTHENTICATED');
});
