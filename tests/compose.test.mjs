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
  assert.equal(sql('banking-db', 'SELECT name FROM schema_migrations'), '0001_customers.sql');
  assert.equal(sql('university-db', 'SELECT name FROM schema_migrations'), '0001_students.sql');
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
  assert.equal(sql('university-db', 'SELECT count(*) FROM schema_migrations'), '1');
});
