import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { compose, endpoint, eventually, sql } from './support/compose.mjs';
import { paymentClient, paymentFixture } from './support/payments.mjs';

async function request(service, path) {
  return fetch(endpoint(service, path), {
    headers: { connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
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
  const tables =
    "SELECT coalesce(to_regclass('customers')::text, '-') || ':' || coalesce(to_regclass('students')::text, '-')";
  assert.equal(sql('banking-db', tables), 'customers:-');
  assert.equal(sql('university-db', tables), '-:students');
  assert.equal(
    sql('banking-db', 'SELECT name FROM schema_migrations ORDER BY name'),
    [
      '0001_customers.sql',
      '0002_accounts.sql',
      '0003_payment_authorization.sql',
      '0004_settlement.sql',
      '0005_operations.sql',
      '0006_drop_unused_capture_function.sql',
      '0007_otp_outbox.sql',
    ].join('\n'),
  );
  assert.equal(
    sql('university-db', 'SELECT name FROM schema_migrations ORDER BY name'),
    [
      '0001_students.sql',
      '0002_obligations.sql',
      '0003_confirmation.sql',
      '0004_operations.sql',
    ].join('\n'),
  );
});

test('web shell, Mailpit, and Nginx API gateway are reachable with correlation tracing', async () => {
  const web = await request('web', '/');
  assert.equal(web.status, 200);
  assert.match(await web.text(), /iBanking Tuition Payment/);
  const mailpit = await request('mailpit', '/mailpit/readyz');
  assert.equal(mailpit.status, 200);
  await mailpit.text();
  const gateway = await request('gateway', '/');
  assert.equal(gateway.status, 200);
  assert.ok(gateway.headers.get('x-request-id'), 'Gateway must set X-Request-ID');
  assert.match(await gateway.text(), /iBanking Tuition Payment/);
  const gatewayMailpit = await request('gateway', '/mailpit/');
  assert.equal(gatewayMailpit.status, 200);
  await gatewayMailpit.text();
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
  assert.equal(sql('university-db', 'SELECT count(*) FROM schema_migrations'), '4');
});

test('seeded login, account reads and authoritative tuition lookup work through the Nginx gateway', async () => {
  async function api(path, options = {}) {
    return fetch(endpoint('gateway', '/api/v1' + path), {
      ...options,
      headers: { connection: 'close', ...options.headers },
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
  const correlationId = unauthorized.headers.get('x-request-id');
  assert.ok(correlationId, 'Gateway must attach X-Request-ID on /api/ error responses');
  const unauthorizedBody = await unauthorized.json();
  assert.equal(unauthorizedBody.error.code, 'UNAUTHENTICATED');
  assert.equal(unauthorizedBody.error.correlationId, correlationId);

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
  const forged = await api('/wallet', {
    headers: { authorization: 'Bearer ' + accessToken + 'X' },
  });
  assert.equal(forged.status, 401);
  await forged.json();

  const profile = await api('/me', options);
  assert.equal(profile.status, 200);
  assert.deepEqual(await profile.json(), {
    fullName: 'Demo Payer',
    email: 'payer@example.test',
    phone: '0000000000',
  });

  const balance = await api('/wallet', options);
  assert.equal(balance.status, 200);
  assert.deepEqual(await balance.json(), {
    postedBalanceVnd: '1000000',
    availableBalanceVnd: '1000000',
  });

  const tuition = await api('/students/DEMO001/tuition', options);
  assert.equal(tuition.status, 200);
  assert.deepEqual(await tuition.json(), {
    student: { studentId: 'DEMO001', fullName: 'Demo Student' },
    invoice: {
      invoiceId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
      amountVnd: '800000',
      status: 'UNPAID',
    },
  });

  const lowerTuition = await api('/students/demo001/tuition', options);
  assert.equal(lowerTuition.status, 200);
  assert.deepEqual(await lowerTuition.json(), {
    student: { studentId: 'DEMO001', fullName: 'Demo Student' },
    invoice: {
      invoiceId: 'fbf6a0bf-33ad-460a-938a-f348ae5f56f5',
      amountVnd: '800000',
      status: 'UNPAID',
    },
  });

  const invalidMssv = await api(
    '/students/' + encodeURIComponent('DEMO 001') + '/tuition',
    options,
  );
  assert.equal(invalidMssv.status, 400);
  assert.equal((await invalidMssv.json()).error.code, 'VALIDATION_ERROR');

  for (const [id, code] of [
    ['missing', 'STUDENT_NOT_FOUND'],
    ['DEMO002', 'OBLIGATION_NOT_FOUND'],
  ]) {
    const absent = await api('/students/' + id + '/tuition', options);
    assert.equal(absent.status, 404);
    assert.equal((await absent.json()).error.code, code);
  }

  const direct = await request('university', '/v1/students/DEMO001/tuition');
  assert.equal(direct.status, 401);
  assert.equal((await direct.json()).code, 'UNAUTHENTICATED');
});

test('OTP replay and restart lead to one successful capture, history entry and receipt', async () => {
  const fixture = paymentFixture();
  const { accessToken, base, command, issue, messages, initiation } = await paymentClient(fixture);

  const first = await issue();
  const second = await issue();
  assert.ok(first.code !== second.code, 'concurrent active challenges must have distinct codes');
  const conflict = await command('', { ...initiation, acceptedTermsVersion: 'other' }, first.key);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'IDEMPOTENCY_KEY_CONFLICT');

  const mixedCaseReplay = await command(
    '',
    {
      ...initiation,
      invoiceId: initiation.invoiceId.toUpperCase(),
      studentId: initiation.studentId.toLowerCase(),
    },
    first.key,
  );
  assert.equal(mixedCaseReplay.status, 201);
  assert.equal((await mixedCaseReplay.json()).paymentId, first.paymentId);

  const upperStatus = await fetch(base + '/' + first.paymentId.toUpperCase(), {
    headers: { authorization: 'Bearer ' + accessToken, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(upperStatus.status, 200);
  assert.equal((await upperStatus.json()).paymentId, first.paymentId);

  const route = '/' + first.paymentId + '/verify-otp';
  const incorrect = { otp: second.code };
  const badKey = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    const rejected = await command(route, incorrect, badKey);
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).error.code, 'OTP_INVALID');
  }
  assert.equal(
    sql(
      'banking-db',
      "SELECT failed_attempts FROM otp_challenges WHERE payment_id = '" + first.paymentId + "'",
    ),
    '1',
  );

  const valid = { otp: first.code };
  const key = crypto.randomUUID();
  const results = await Promise.all([
    command(route, valid, key),
    command(route, valid, crypto.randomUUID()),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [202, 409]);
  const success = results.find((result) => result.status === 202);
  assert.ok(success);
  const authorized = await success.json();
  assert.equal(authorized.status, 'PROCESSING');
  // The winning key may be either concurrent request. The persisted result drives the replay.
  const winningKey = sql(
    'banking-db',
    "SELECT key FROM operations WHERE operation = 'VERIFY' AND response->>'paymentId' = '" +
      first.paymentId +
      "'",
  );
  compose('restart', 'banking');
  compose('up', '-d', '--wait', '--wait-timeout', '20', 'banking');
  const replayed = await command(route, valid, winningKey);
  assert.equal(replayed.status, 202);
  assert.deepEqual(await replayed.json(), authorized);
  assert.equal(
    sql(
      'banking-db',
      "SELECT status FROM otp_challenges WHERE payment_id = '" + first.paymentId + "'",
    ),
    'CONSUMED',
  );
  assert.equal(
    sql(
      'banking-db',
      "SELECT count(*) FROM outbox WHERE operation = 'REVALIDATE' AND payment_id = '" +
        first.paymentId +
        "'",
    ),
    '1',
  );

  sql(
    'banking-db',
    "WITH stamp AS (SELECT clock_timestamp() AS now) UPDATE otp_challenges SET created_at = stamp.now - interval '2 minutes', expires_at = stamp.now - interval '1 minute' FROM stamp WHERE payment_id = '" +
      second.paymentId +
      "'",
  );
  const expired = await command(
    '/' + second.paymentId + '/verify-otp',
    { otp: second.code },
    crypto.randomUUID(),
  );
  assert.equal(expired.status, 422);
  assert.equal((await expired.json()).error.code, 'OTP_EXPIRED');
  const status = await fetch(base.href + '/' + second.paymentId, {
    headers: { authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, 'EXPIRED');
  await eventually(
    () =>
      sql('banking-db', "SELECT status FROM payments WHERE id = '" + first.paymentId + "'") ===
      'SUCCEEDED',
  );
  assert.equal(
    sql(
      'banking-db',
      "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" +
        fixture.accountId +
        "'",
    ),
    '200000:0',
  );
  assert.equal(
    sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
    'PAID',
  );
  assert.equal(
    sql(
      'banking-db',
      `SELECT count(*) || ':' || sum(e.signed_amount_vnd) FROM journals j
    JOIN journal_entries e ON e.journal_id = j.id WHERE j.payment_id = '${first.paymentId}'`,
    ),
    '2:0',
  );

  const history = await fetch(base, { headers: { authorization: 'Bearer ' + accessToken } });
  assert.equal(history.status, 200);
  const { items } = await history.json();
  assert.equal(items.length, 1);
  assert.equal(items[0].paymentId, first.paymentId);

  await eventually(async () =>
    (await messages()).some(
      (message) =>
        message.Subject === 'iBanking tuition payment receipt' &&
        message.Snippet.includes(first.paymentId),
    ),
  );

  const settings = JSON.parse(compose('config', '--format', 'json')).services.banking.environment;
  const stored = JSON.parse(
    sql(
      'university-db',
      `SELECT json_build_object('eventId', w.id, 'result', o.result)
    FROM work w JOIN confirmation_operations o USING (bank_id, payment_id)
    WHERE w.payment_id = '${first.paymentId}' AND w.operation = 'CALLBACK'`,
    ),
  );
  for (let i = 0; i < 2; i++) {
    const replay = await fetch(endpoint('banking', '/internal/v1/university/tuition-outcomes'), {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + settings.UNIVERSITY_CALLBACK_TOKEN,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify(stored),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(replay.status, 204);
  }
  assert.equal(
    sql('banking-db', "SELECT count(*) FROM journals WHERE payment_id = '" + first.paymentId + "'"),
    '1',
  );
});

test('University rejects a version change after Banking holds funds and Banking releases without posting', async () => {
  const fixture = paymentFixture();
  const { command, issue, base, accessToken } = await paymentClient(fixture);
  const { paymentId, code } = await issue();
  const writer = spawn(
    'docker',
    [
      'compose',
      '--env-file',
      '.env',
      'exec',
      '-T',
      'university-db',
      'sh',
      '-c',
      'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const exited = once(writer, 'exit');
  const lines = createInterface({ input: writer.stdout });
  try {
    const acquired = once(lines, 'line', { signal: AbortSignal.timeout(5000) });
    writer.stdin.write(
      "BEGIN; UPDATE obligations SET version = '2' WHERE id = '" + fixture.invoiceId + "';\n",
    );
    assert.deepEqual(await acquired, ['BEGIN']);
    await eventually(
      () =>
        sql(
          'university-db',
          "SELECT count(*) FROM pg_locks WHERE locktype = 'relation' AND granted AND relation = 'obligations'::regclass AND mode = 'RowExclusiveLock'",
        ) === '1',
    );
    const authorized = await command(
      '/' + paymentId + '/verify-otp',
      { otp: code },
      crypto.randomUUID(),
    );
    assert.equal(authorized.status, 202);
    await eventually(
      () =>
        sql('banking-db', "SELECT status FROM holds WHERE payment_id = '" + paymentId + "'") ===
        'ACTIVE',
    );
    assert.equal(
      sql(
        'banking-db',
        "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" +
          fixture.accountId +
          "'",
      ),
      '1000000:800000',
    );
    writer.stdin.end('COMMIT;\n');
    assert.deepEqual(await exited, [0, null]);
  } finally {
    lines.close();
    if (!writer.stdin.destroyed) writer.stdin.end();
    await exited;
  }
  await eventually(
    () =>
      sql('banking-db', "SELECT status FROM holds WHERE payment_id = '" + paymentId + "'") ===
      'RELEASED',
  );
  assert.equal(
    sql(
      'banking-db',
      "SELECT status || ':' || failure_code FROM payments WHERE id = '" + paymentId + "'",
    ),
    'FAILED:OBLIGATION_CHANGED',
  );
  assert.equal(
    sql(
      'banking-db',
      "SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '" +
        fixture.accountId +
        "'",
    ),
    '1000000:0',
  );
  assert.equal(
    sql('banking-db', "SELECT count(*) FROM journals WHERE payment_id = '" + paymentId + "'"),
    '0',
  );
  assert.equal(
    sql(
      'banking-db',
      "SELECT count(*) FROM obligation_guards WHERE payment_id = '" + paymentId + "'",
    ),
    '0',
  );
  assert.equal(
    sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
    'OPEN',
  );
  const history = await fetch(base, { headers: { authorization: 'Bearer ' + accessToken } });
  assert.deepEqual(await history.json(), { items: [], nextCursor: null });
});

test('University closure is durable and fences a delayed identical submission', async () => {
  const fixture = paymentFixture();
  const settings = JSON.parse(compose('config', '--format', 'json')).services.university
    .environment;
  const paymentId = crypto.randomUUID();
  const url = endpoint(
    'university',
    '/v1/banks/' + settings.PARTNER_BANK_ID + '/tuition-confirmations/' + paymentId,
  );
  const headers = {
    authorization: 'Bearer ' + settings.BANK_PARTNER_TOKEN,
    'content-type': 'application/json',
  };
  const envelope = {
    obligationId: fixture.invoiceId,
    expectedVersion: '1',
    amountVnd: '800000',
    currency: 'VND',
    acceptUntil: new Date(Date.now() - 60_000).toISOString(),
  };
  const send = (target, body) =>
    fetch(target, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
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
  assert.equal(
    sql('university-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
    'OPEN',
  );
});

test('OTP transactional outbox encrypts at rest and retries transient SMTP outages automatically', async () => {
  const fixture = paymentFixture();
  const { accessToken, base, command, messages, initiation } = await paymentClient(fixture);
  const key = crypto.randomUUID();
  const before = new Set((await messages()).map((message) => message.ID));
  let payment;
  try {
    compose('stop', 'mailpit');
    const created = await command('', initiation, key);
    assert.equal(created.status, 201);
    payment = await created.json();
    assert.equal(payment.deliveryStatus, 'REQUESTED');
    await eventually(
      () =>
        Number(
          sql(
            'banking-db',
            `SELECT attempts FROM otp_outbox WHERE payment_id = '${payment.paymentId}'`,
          ),
        ) >= 1,
    );
    assert.equal(
      sql(
        'banking-db',
        `SELECT status || ':' || (encrypted_otp IS NOT NULL)::text FROM otp_outbox WHERE payment_id = '${payment.paymentId}'`,
      ),
      'PENDING:true',
    );
  } finally {
    compose('up', '-d', '--wait', '--wait-timeout', '20', 'mailpit');
  }
  await eventually(
    () =>
      sql(
        'banking-db',
        `SELECT status || ':' || (encrypted_otp IS NULL)::text FROM otp_outbox WHERE payment_id = '${payment.paymentId}'`,
      ) === 'DONE:true',
    'Expected OTP outbox retry to finish and scrub ciphertext',
    25_000,
  );
  const status = await fetch(base.href + '/' + payment.paymentId, {
    headers: { authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).deliveryStatus, 'ACCEPTED_BY_SMTP');
  const delivered = (await messages()).filter(
    (message) =>
      !before.has(message.ID) &&
      message.To.some((address) => address.Address === fixture.email) &&
      message.Subject === 'iBanking tuition payment verification',
  );
  assert.equal(delivered.length, 1);
});
