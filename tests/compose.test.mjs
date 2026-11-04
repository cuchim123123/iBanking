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
  assert.equal(sql('banking-db', 'SELECT name FROM schema_migrations ORDER BY name'), ['0001_customers.sql', '0002_accounts.sql', '0003_payment_authorization.sql'].join('\n'));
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

test('OTP email, concurrent authorization, idempotency and expiry use durable Banking state', async () => {
  const login = await fetch(endpoint('banking', '/api/v1/auth/login'), {
    method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ username: 'demo', password: 'local-tuition-demo' }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(login.status, 200);
  const { accessToken } = await login.json();
  const base = endpoint('banking', '/api/v1/payments');
  const mailpit = endpoint('mailpit', '/api/v1/messages');

  async function command(path, body, key) {
    return fetch(base.href + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + accessToken, connection: 'close',
        'content-type': 'application/json', 'idempotency-key': key,
      },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
  }
  async function messages() {
    const result = await fetch(mailpit, { signal: AbortSignal.timeout(5000) });
    assert.equal(result.status, 200);
    return (await result.json()).messages;
  }

  const fixture = {
    studentId: 'DEMO001', invoiceId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5', acceptedTermsVersion: 'v1',
  };
  async function issue() {
    const before = new Set((await messages()).map(message => message.ID));
    const key = crypto.randomUUID();
    const [first, duplicate] = await Promise.all([
      command('', fixture, key), command('', fixture, key),
    ]);
    assert.equal(first.status, 201);
    assert.equal(duplicate.status, 201);
    const payment = await first.json();
    assert.deepEqual(await duplicate.json(), payment);
    assert.equal(first.headers.get('location'), '/api/v1/payments/' + payment.paymentId);
    const newMessages = (await messages()).filter(message => !before.has(message.ID));
    assert.equal(newMessages.length, 1, 'same-key initiation must send one email');
    const detail = await fetch(new URL('/api/v1/message/' + newMessages[0].ID, mailpit), {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(detail.status, 200);
    const code = /verification code is ([0-9]{6})\b/.exec((await detail.json()).Text)?.[1];
    assert.ok(code, 'verification email must contain a six-digit code');
    assert.match(payment.paymentId, /^[a-f0-9-]{36}$/);
    return { paymentId: payment.paymentId, key, code };
  }

  const first = await issue();
  const second = await issue();
  assert.ok(first.code !== second.code, 'concurrent active challenges must have distinct codes');
  const conflict = await command('', { ...fixture, acceptedTermsVersion: 'other' }, first.key);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'IDEMPOTENCY_KEY_CONFLICT');

  const route = '/' + first.paymentId + '/verify-otp';
  const incorrect = { otp: second.code };
  const badKey = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    const rejected = await command(route, incorrect, badKey);
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).error.code, 'OTP_INVALID');
  }
  assert.equal(sql('banking-db', "SELECT failed_attempts FROM otp_challenges WHERE payment_id = '" + first.paymentId + "'"), '1');

  const valid = { otp: first.code };
  const key = crypto.randomUUID();
  const results = await Promise.all([command(route, valid, key), command(route, valid, crypto.randomUUID())]);
  assert.deepEqual(results.map(result => result.status).sort(), [202, 409]);
  const success = results.find(result => result.status === 202);
  assert.ok(success);
  const authorized = await success.json();
  assert.equal(authorized.status, 'PROCESSING');
  // The winning key may be either concurrent request. The persisted result drives the replay.
  const winningKey = sql('banking-db', "SELECT key FROM operations WHERE operation = 'VERIFY' AND response->>'paymentId' = '" + first.paymentId + "'");
  compose('restart', 'banking');
  compose('up', '-d', '--wait', '--wait-timeout', '20', 'banking');
  const replayed = await command(route, valid, winningKey);
  assert.equal(replayed.status, 202);
  assert.deepEqual(await replayed.json(), authorized);
  assert.equal(sql('banking-db', "SELECT status FROM otp_challenges WHERE payment_id = '" + first.paymentId + "'"), 'CONSUMED');
  assert.equal(sql('banking-db', "SELECT count(*) FROM outbox WHERE operation = 'REVALIDATE' AND payment_id = '" + first.paymentId + "'"), '1');

  sql('banking-db', "WITH stamp AS (SELECT clock_timestamp() AS now) UPDATE otp_challenges SET created_at = stamp.now - interval '2 minutes', expires_at = stamp.now - interval '1 minute' FROM stamp WHERE payment_id = '" + second.paymentId + "'");
  const expired = await command('/' + second.paymentId + '/verify-otp', { otp: second.code }, crypto.randomUUID());
  assert.equal(expired.status, 422);
  assert.equal((await expired.json()).error.code, 'OTP_EXPIRED');
  const status = await fetch(base.href + '/' + second.paymentId, {
    headers: { authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, 'EXPIRED');
  assert.equal(sql('banking-db', "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE role = 'PAYER'"), '1000000:0');
});
