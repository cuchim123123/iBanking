import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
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
  assert.equal(sql('banking-db', 'SELECT name FROM schema_migrations ORDER BY name'), ['0001_customers.sql', '0002_accounts.sql', '0003_payment_authorization.sql', '0004_settlement.sql'].join('\n'));
  assert.equal(sql('university-db', 'SELECT name FROM schema_migrations ORDER BY name'), ['0001_students.sql', '0002_obligations.sql', '0003_confirmation.sql'].join('\n'));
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
  assert.equal(sql('university-db', 'SELECT count(*) FROM schema_migrations'), '3');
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

function paymentFixture() {
  const payerId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const invoiceId = crypto.randomUUID();
  const username = 'test-' + payerId;
  const studentId = 'T-' + invoiceId;
  sql('banking-db', `INSERT INTO customers (id, username, password_hash, full_name, phone, email)
    SELECT '${payerId}', '${username}', password_hash, 'Payment Test', phone, email FROM customers WHERE username = 'demo';
    INSERT INTO accounts (id, customer_id, role, posted_balance_vnd)
    VALUES ('${accountId}', '${payerId}', 'PAYER', 1000000)`);
  sql('university-db', `INSERT INTO students (mssv, full_name) VALUES ('${studentId}', 'Payment Test Student');
    INSERT INTO obligations (id, mssv, amount_vnd, version, status)
    VALUES ('${invoiceId}', '${studentId}', 800000, '1', 'OPEN')`);
  return { payerId, accountId, invoiceId, username, studentId, acceptedTermsVersion: 'v1' };
}

async function eventually(check) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail('Expected committed payment state did not arrive');
}

async function paymentClient(fixture) {
  const login = await fetch(endpoint('banking', '/api/v1/auth/login'), {
    method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ username: fixture.username, password: 'local-tuition-demo' }),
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

  const { studentId, invoiceId, acceptedTermsVersion } = fixture;
  const initiation = { studentId, invoiceId, acceptedTermsVersion };
  async function issue() {
    const before = new Set((await messages()).map(message => message.ID));
    const key = crypto.randomUUID();
    const [first, duplicate] = await Promise.all([
      command('', initiation, key), command('', initiation, key),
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
  return { accessToken, base, command, issue, messages, initiation };
}

test('OTP replay and restart lead to one successful capture, history entry and receipt', async () => {
  const fixture = paymentFixture();
  const { accessToken, base, command, issue, messages, initiation } = await paymentClient(fixture);

  const first = await issue();
  const second = await issue();
  assert.ok(first.code !== second.code, 'concurrent active challenges must have distinct codes');
  const conflict = await command('', { ...initiation, acceptedTermsVersion: 'other' }, first.key);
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
  await eventually(() => sql('banking-db', "SELECT status FROM payments WHERE id = '" + first.paymentId + "'") === 'SUCCEEDED');
  assert.equal(sql('banking-db', "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" + fixture.accountId + "'"), '200000:0');
  assert.equal(sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"), 'PAID');
  assert.equal(sql('banking-db', `SELECT count(*) || ':' || sum(e.signed_amount_vnd) FROM journals j
    JOIN journal_entries e ON e.journal_id = j.id WHERE j.payment_id = '${first.paymentId}'`), '2:0');

  const history = await fetch(base, { headers: { authorization: 'Bearer ' + accessToken } });
  assert.equal(history.status, 200);
  const { items } = await history.json();
  assert.equal(items.length, 1);
  assert.equal(items[0].paymentId, first.paymentId);

  await eventually(async () => (await messages()).some(message =>
    message.Subject === 'iBanking tuition payment receipt' &&
    message.Snippet.includes(first.paymentId)));

  const settings = JSON.parse(compose('config', '--format', 'json')).services.banking.environment;
  const stored = JSON.parse(sql('university-db', `SELECT json_build_object('eventId', w.id, 'result', o.result)
    FROM work w JOIN confirmation_operations o USING (bank_id, payment_id)
    WHERE w.payment_id = '${first.paymentId}' AND w.operation = 'CALLBACK'`));
  for (let i = 0; i < 2; i++) {
    const replay = await fetch(endpoint('banking', '/internal/v1/university/tuition-outcomes'), {
      method: 'POST', headers: { authorization: 'Bearer ' + settings.UNIVERSITY_CALLBACK_TOKEN,
        'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify(stored), signal: AbortSignal.timeout(5000),
    });
    assert.equal(replay.status, 204);
  }
  assert.equal(sql('banking-db', "SELECT count(*) FROM journals WHERE payment_id = '" + first.paymentId + "'"), '1');
});

test('University rejects a version change after Banking holds funds and Banking releases without posting', async () => {
  const fixture = paymentFixture();
  const { command, issue, base, accessToken } = await paymentClient(fixture);
  const { paymentId, code } = await issue();
  const writer = spawn('docker', ['compose', '--env-file', '.env', 'exec', '-T', 'university-db', 'sh', '-c',
    'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
  { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(writer, 'exit');
  const lines = createInterface({ input: writer.stdout });
  try {
    const acquired = once(lines, 'line', { signal: AbortSignal.timeout(5000) });
    writer.stdin.write("BEGIN; UPDATE obligations SET version = '2' WHERE id = '" + fixture.invoiceId + "';\n");
    assert.deepEqual(await acquired, ['BEGIN']);
    await eventually(() => sql('university-db', "SELECT count(*) FROM pg_locks WHERE locktype = 'relation' AND granted AND relation = 'obligations'::regclass AND mode = 'RowExclusiveLock'") === '1');
    const authorized = await command('/' + paymentId + '/verify-otp', { otp: code }, crypto.randomUUID());
    assert.equal(authorized.status, 202);
    await eventually(() => sql('banking-db', "SELECT status FROM holds WHERE payment_id = '" + paymentId + "'") === 'ACTIVE');
    assert.equal(sql('banking-db', "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" + fixture.accountId + "'"), '1000000:800000');
    writer.stdin.end('COMMIT;\n');
    assert.deepEqual(await exited, [0, null]);
  } finally {
    lines.close();
    if (!writer.stdin.destroyed) writer.stdin.end();
    await exited;
  }
  await eventually(() => sql('banking-db', "SELECT status FROM holds WHERE payment_id = '" + paymentId + "'") === 'RELEASED');
  assert.equal(sql('banking-db', "SELECT status || ':' || failure_code FROM payments WHERE id = '" + paymentId + "'"), 'FAILED:OBLIGATION_CHANGED');
  assert.equal(sql('banking-db', "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" + fixture.accountId + "'"), '1000000:0');
  assert.equal(sql('banking-db', "SELECT count(*) FROM journals WHERE payment_id = '" + paymentId + "'"), '0');
  assert.equal(sql('banking-db', "SELECT count(*) FROM obligation_guards WHERE payment_id = '" + paymentId + "'"), '0');
  assert.equal(sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"), 'OPEN');
  const history = await fetch(base, { headers: { authorization: 'Bearer ' + accessToken } });
  assert.deepEqual(await history.json(), { items: [], nextCursor: null });
});

test('University closure is durable and fences a delayed identical submission', async () => {
  const fixture = paymentFixture();
  const settings = JSON.parse(compose('config', '--format', 'json')).services.university.environment;
  const paymentId = crypto.randomUUID();
  const url = endpoint('university', '/v1/banks/' + settings.PARTNER_BANK_ID + '/tuition-confirmations/' + paymentId);
  const headers = { authorization: 'Bearer ' + settings.BANK_PARTNER_TOKEN, 'content-type': 'application/json' };
  const envelope = { obligationId: fixture.invoiceId, expectedVersion: '1', amountVnd: '800000',
    currency: 'VND', acceptUntil: new Date(Date.now() - 60_000).toISOString() };
  const send = (target, body) => fetch(target, { method: 'PUT', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  const close = await send(url.href + '/closure', envelope);
  assert.equal(close.status, 200);
  const evidence = await close.json();
  assert.equal(evidence.outcome, 'CLOSED');
  const late = await send(url, envelope);
  assert.equal(late.status, 200);
  assert.deepEqual(await late.json(), evidence);
  const changed = await send(url, { ...envelope, amountVnd: '810000' });
  assert.equal(changed.status, 409);
  const malformed = await send(url, { ...envelope, amountVnd: 'bad' });
  assert.equal(malformed.status, 400);
  const inquiry = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
  assert.equal(inquiry.status, 200);
  assert.deepEqual(await inquiry.json(), evidence);
  assert.equal(sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"), 'OPEN');
});
