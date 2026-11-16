import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

import { compose, endpoint, eventually, sql } from './support/compose.mjs';
import { payerFixture, paymentClient, paymentFixture } from './support/payments.mjs';

async function request(service, path) {
  return fetch(endpoint(service, path), {
    headers: { connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
}

test('each API is ready and Banking can reach Tuition through HTTP', async () => {
  for (const [service, path] of [
    ['banking', '/health/ready'],
    ['tuition', '/health/ready'],
    ['student', '/health/ready'],
    ['banking', '/health/tuition'],
    ['web', '/health/tuition'],
  ]) {
    const response = await request(service, path);
    assert.equal(response.status, 200, service + path);
    assert.deepEqual(await response.json(), { status: 'ok' });
  }
});

test('independent PostgreSQL databases and MongoDB replica set initialize cleanly', () => {
  const tables =
    "SELECT coalesce(to_regclass('customers')::text, '-') || ':' || coalesce(to_regclass('students')::text, '-') || ':' || coalesce(to_regclass('obligations')::text, '-') || ':' || coalesce(to_regclass('student_snapshots')::text, '-')";
  assert.equal(sql('banking-db', tables), 'customers:-:-:-');
  assert.equal(sql('tuition-db', tables), '-:-:obligations:student_snapshots');
  assert.equal(sql('student-db', tables), '-:students:-:-');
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
      '0008_debezium_outbox_and_watermarks.sql',
      '0009_payment_mssv.sql',
    ].join('\n'),
  );
  assert.equal(
    sql('tuition-db', 'SELECT name FROM schema_migrations ORDER BY name'),
    [
      '0001_student_snapshots.sql',
      '0002_obligations.sql',
      '0003_confirmation.sql',
      '0004_operations.sql',
      '0005_tuition_outbox.sql',
    ].join('\n'),
  );
  assert.equal(
    sql('student-db', 'SELECT name FROM schema_migrations ORDER BY name'),
    ['0001_students.sql', '0002_outbox_and_heartbeat.sql'].join('\n'),
  );

  const mongoInfo = JSON.parse(
    compose(
      'exec',
      '-T',
      'banking-read-mongo',
      'mongosh',
      '--quiet',
      '--eval',
      'JSON.stringify({ setName: db.hello().setName, isWritablePrimary: db.hello().isWritablePrimary, collections: db.getSiblingDB("banking_read").getCollectionNames().sort() })',
    ),
  );
  assert.equal(mongoInfo.setName, 'rs0');
  assert.equal(mongoInfo.isWritablePrimary, true);
  for (const name of [
    'customer_snapshots',
    'payer_projection_watermarks',
    'payment_history_cases',
    'processed_events',
    'student_snapshots',
    'tuition_snapshots',
  ]) {
    assert.ok(mongoInfo.collections.includes(name), `Missing MongoDB collection: ${name}`);
  }
});

test('web shell, Mailpit, and Nginx API gateway are reachable with correlation tracing', async () => {
  const web = await request('web', '/');
  assert.equal(web.status, 200);
  assert.match(await web.text(), /iBanking Tuition Payment/);
  const mailpit = await request('mailpit', '/mailpit/readyz');
  assert.equal(mailpit.status, 200);
  await mailpit.text();
  const kafbatHealth = await request('kafbat-ui', '/actuator/health');
  assert.equal(kafbatHealth.status, 200);
  assert.equal((await kafbatHealth.json()).status, 'UP');
  const kafbatClusters = await request('kafbat-ui', '/api/clusters');
  assert.equal(kafbatClusters.status, 200);
  const clustersBody = await kafbatClusters.json();
  assert.ok(
    Array.isArray(clustersBody) &&
      clustersBody.some(
        (cluster) =>
          cluster.name === 'ibanking' &&
          cluster.status === 'ONLINE' &&
          Array.isArray(cluster.features) &&
          cluster.features.includes('KAFKA_CONNECT'),
      ),
    'Expected ONLINE ibanking cluster with KAFKA_CONNECT in Kafbat UI',
  );
  const gateway = await request('gateway', '/');
  assert.equal(gateway.status, 200);
  assert.ok(gateway.headers.get('x-request-id'), 'Gateway must set X-Request-ID');
  assert.match(await gateway.text(), /iBanking Tuition Payment/);
  const gatewayMailpit = await request('gateway', '/mailpit/');
  assert.equal(gatewayMailpit.status, 200);
  await gatewayMailpit.text();

  const adminToken = JSON.parse(compose('config', '--format', 'json')).services.banking.environment
    .ADMIN_API_TOKEN;
  assert.ok(adminToken, 'ADMIN_API_TOKEN must be configured');

  // iBanking Nginx gateway must never coordinate or proxy requests to University admin APIs.
  for (const forbiddenUniversityPath of ['/student-admin/students', '/tuition-admin/obligations']) {
    const blocked = await request('gateway', forbiddenUniversityPath);
    assert.equal(
      blocked.status,
      404,
      `iBanking gateway must not expose ${forbiddenUniversityPath}`,
    );
    await blocked.body?.cancel();
  }

  // iBanking gateway serves only iBanking Admin APIs; University has its own separate gateway & portal.
  const bankAdminUnauth = await request('gateway', '/api/admin/v1/accounts');
  assert.equal(bankAdminUnauth.status, 401);
  await bankAdminUnauth.body?.cancel();
  const bankAdminAuthed = await fetch(endpoint('gateway', '/api/admin/v1/accounts'), {
    headers: { authorization: 'Bearer ' + adminToken, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(bankAdminAuthed.status, 200);
  await bankAdminAuthed.body?.cancel();

  const uniUi = await request('university-gateway', '/');
  assert.equal(uniUi.status, 200);
  assert.match(await uniUi.text(), /University Admin Portal/);

  for (const uniPath of ['/student-admin/students', '/tuition-admin/obligations']) {
    const unauth = await request('university-gateway', uniPath);
    assert.equal(unauth.status, 401, uniPath);
    await unauth.body?.cancel();
    const authed = await fetch(endpoint('university-gateway', uniPath), {
      headers: { authorization: 'Bearer ' + adminToken, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(authed.status, 200, uniPath);
    await authed.body?.cancel();
  }
});

test('Banking stays ready when Tuition is down and recovers after restart', async () => {
  compose('stop', 'tuition');
  try {
    const local = await request('banking', '/health/ready');
    const remote = await request('banking', '/health/tuition');
    assert.equal(local.status, 200);
    assert.equal(remote.status, 503);
    await Promise.all([local.text(), remote.text()]);
  } finally {
    compose('up', '-d', '--wait', '--wait-timeout', '20', 'tuition');
  }
  const recovered = await request('banking', '/health/tuition');
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { status: 'ok' });
  assert.equal(sql('tuition-db', 'SELECT count(*) FROM schema_migrations'), '5');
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

  const direct = await request('tuition', '/v1/students/DEMO001/tuition');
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
    sql('tuition-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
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
      'tuition-db',
      `SELECT json_build_object('eventId', w.id, 'result', o.result)
    FROM work w JOIN confirmation_operations o USING (bank_id, payment_id)
    WHERE w.payment_id = '${first.paymentId}' AND w.operation = 'CALLBACK'`,
    ),
  );
  for (let i = 0; i < 2; i++) {
    const replay = await fetch(endpoint('banking', '/internal/v1/university/tuition-outcomes'), {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + settings.TUITION_CALLBACK_TOKEN,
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
      'tuition-db',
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
          'tuition-db',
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
    sql('tuition-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
    'OPEN',
  );
  const history = await fetch(base, { headers: { authorization: 'Bearer ' + accessToken } });
  assert.deepEqual(await history.json(), { items: [], nextCursor: null });
});

test('Tuition closure is durable and fences a delayed identical submission', async () => {
  const fixture = paymentFixture();
  const settings = JSON.parse(compose('config', '--format', 'json')).services.tuition.environment;
  const paymentId = crypto.randomUUID();
  const url = endpoint(
    'tuition',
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
    sql('tuition-db', "SELECT status FROM obligations WHERE id = '" + fixture.invoiceId + "'"),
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

function adminTokenFromCompose() {
  const token = JSON.parse(compose('config', '--format', 'json')).services.banking.environment
    .ADMIN_API_TOKEN;
  assert.ok(token, 'ADMIN_API_TOKEN must be configured in compose environment');
  return token;
}

test('Debezium runs exclusively for Banking DB and University integrates strictly via RESTful APIs', async () => {
  const connectorsResponse = await request('debezium-connect', '/connectors');
  assert.equal(connectorsResponse.status, 200);
  const connectors = await connectorsResponse.json();
  assert.deepEqual(connectors, ['banking-outbox-connector']);

  const statusRes = await request(
    'debezium-connect',
    '/connectors/banking-outbox-connector/status',
  );
  assert.equal(statusRes.status, 200, 'Missing Debezium connector banking-outbox-connector');
  const statusBody = await statusRes.json();
  assert.equal(statusBody.connector.state, 'RUNNING', 'banking-outbox-connector');
  assert.ok(
    statusBody.tasks.length >= 1 && statusBody.tasks[0].state === 'RUNNING',
    'banking-outbox-connector',
  );

  const adminToken = adminTokenFromCompose();
  const mssv = 'RST' + crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  const createStudent = await fetch(endpoint('university-gateway', '/student-admin/students'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + adminToken,
      'content-type': 'application/json',
      connection: 'close',
    },
    body: JSON.stringify({
      mssv,
      fullName: 'REST Initial Student',
      faculty: 'Software Engineering',
      enrollmentStatus: 'ACTIVE',
    }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(createStudent.status, 201);

  const putObligation = await fetch(
    endpoint(
      'university-gateway',
      `/tuition-admin/students/${encodeURIComponent(mssv)}/obligation`,
    ),
    {
      method: 'PUT',
      headers: {
        authorization: 'Bearer ' + adminToken,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify({ amountVnd: '900000' }),
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(putObligation.status, 200);

  const login = await fetch(endpoint('gateway', '/api/v1/auth/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ username: 'demo', password: 'local-tuition-demo' }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(login.status, 200);
  const { accessToken } = await login.json();

  compose('stop', 'student');
  try {
    assert.equal((await request('banking', '/health/ready')).status, 200);
    const lookup = await fetch(endpoint('gateway', `/api/v1/students/${mssv}/tuition`), {
      headers: { authorization: 'Bearer ' + accessToken, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(lookup.status, 200);
    const body = await lookup.json();
    assert.equal(body.student.studentId, mssv);
    assert.equal(body.student.fullName, 'REST Initial Student');
    assert.equal(body.invoice.amountVnd, '900000');
    assert.equal(body.invoice.status, 'UNPAID');
  } finally {
    compose('up', '-d', '--wait', '--wait-timeout', '25', 'student');
  }
});

test('Banking Kafka CDC projects MongoDB history with REST studentName, filters, and timeline without external Debezium', async () => {
  const adminToken = adminTokenFromCompose();
  const payer = payerFixture();
  const mssv = 'MC' + crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();

  const createStudent = await fetch(endpoint('university-gateway', '/student-admin/students'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + adminToken,
      'content-type': 'application/json',
      connection: 'close',
    },
    body: JSON.stringify({
      mssv,
      fullName: 'REST Enrolled Name',
      faculty: 'Information Systems',
      enrollmentStatus: 'ACTIVE',
    }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(createStudent.status, 201);

  const putObligation = await fetch(
    endpoint(
      'university-gateway',
      `/tuition-admin/students/${encodeURIComponent(mssv)}/obligation`,
    ),
    {
      method: 'PUT',
      headers: {
        authorization: 'Bearer ' + adminToken,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify({ amountVnd: '800000' }),
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(putObligation.status, 200);
  const obligationView = await putObligation.json();
  const invoiceId = obligationView.obligation.obligationId;

  const client = await paymentClient({
    ...payer,
    invoiceId,
    studentId: mssv,
    acceptedTermsVersion: 'v1',
  });
  const issued = await client.issue();
  const verified = await client.command(
    '/' + issued.paymentId + '/verify-otp',
    { otp: issued.code },
    crypto.randomUUID(),
  );
  assert.equal(verified.status, 202);

  await eventually(
    () =>
      sql('banking-db', `SELECT status FROM payments WHERE id = '${issued.paymentId}'`) ===
      'SUCCEEDED',
    'Payment did not reach SUCCEEDED via Kafka settlement signal/sweep',
    25_000,
  );

  let consolidatedItem;
  await eventually(
    async () => {
      const res = await fetch(
        endpoint('banking', `/api/v1/payments?mssv=${encodeURIComponent(mssv)}`),
        {
          headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (res.status !== 200 || res.headers.get('x-read-source') !== 'read-db') return false;
      const body = await res.json();
      const hit = body.items[0];
      if (!hit || hit.enrichmentSource !== 'CONSOLIDATED_MONGO') return false;
      if (hit.tuitionStatus !== 'PAID' || hit.receiptDeliveryStatus !== 'ACCEPTED_BY_SMTP') {
        return false;
      }
      consolidatedItem = hit;
      return true;
    },
    'Expected consolidated MongoDB history case with PAID tuition and ACCEPTED_BY_SMTP receipt',
    25_000,
  );
  assert.equal(consolidatedItem.paymentId, issued.paymentId);
  assert.equal(consolidatedItem.studentName, 'REST Enrolled Name');

  const filteredHit = await fetch(
    endpoint(
      'banking',
      `/api/v1/payments?status=SUCCEEDED&q=${encodeURIComponent('REST Enrolled')}`,
    ),
    {
      headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(filteredHit.status, 200);
  assert.deepEqual(
    (await filteredHit.json()).items.map((item) => item.paymentId),
    [issued.paymentId],
  );

  const filteredMiss = await fetch(
    endpoint('banking', `/api/v1/payments?q=nonexistent_filter_term_xyz`),
    {
      headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(filteredMiss.status, 200);
  assert.deepEqual((await filteredMiss.json()).items, []);

  const timelineRes = await fetch(
    endpoint('banking', `/api/v1/payments/${issued.paymentId}/timeline`),
    {
      headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
      signal: AbortSignal.timeout(5000),
    },
  );
  assert.equal(timelineRes.status, 200);
  const timeline = await timelineRes.json();
  assert.equal(timeline.enrichmentSource, 'CONSOLIDATED_MONGO');
  assert.equal(timeline.studentName, 'REST Enrolled Name');
  assert.equal(timeline.tuitionStatus, 'PAID');
  assert.ok(timeline.steps.length >= 3);
});

test('MongoDB outage triggers PostgreSQL write-fallback and recovers to consolidated read-db', async () => {
  const fixture = paymentFixture();
  const client = await paymentClient(fixture);
  const issued = await client.issue();
  const verified = await client.command(
    '/' + issued.paymentId + '/verify-otp',
    { otp: issued.code },
    crypto.randomUUID(),
  );
  assert.equal(verified.status, 202);
  await eventually(
    async () => {
      const res = await fetch(client.base, {
        headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 200 || res.headers.get('x-read-source') !== 'read-db') return false;
      const body = await res.json();
      return body.items[0]?.paymentId === issued.paymentId && body.items[0]?.status === 'SUCCEEDED';
    },
    'Expected settled MongoDB read projection before outage test',
    25_000,
  );

  compose('stop', 'banking-read-mongo');
  try {
    const fallbackRes = await fetch(client.base, {
      headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(fallbackRes.status, 200);
    assert.equal(fallbackRes.headers.get('x-read-source'), 'write-fallback');
    const body = await fallbackRes.json();
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].paymentId, issued.paymentId);
    assert.equal(body.items[0].invoiceId, fixture.invoiceId);
    assert.equal(body.items[0].amountVnd, '800000');
    assert.ok(body.items[0].postedAt);
    assert.equal(body.items[0].enrichmentSource, 'WRITE_DB_FALLBACK');
  } finally {
    compose('up', '-d', '--wait', '--wait-timeout', '35', 'banking-read-mongo');
  }

  await eventually(
    async () => {
      const res = await fetch(client.base, {
        headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
        signal: AbortSignal.timeout(5000),
      });
      return res.status === 200 && res.headers.get('x-read-source') === 'read-db';
    },
    'Expected read-db header to recover after restarting banking-read-mongo',
    25_000,
  );
});

test('Read model rebuilder CLI reconstructs MongoDB views and increments watermark generation', async () => {
  const fixture = paymentFixture();
  const client = await paymentClient(fixture);
  const issued = await client.issue();
  const verified = await client.command(
    '/' + issued.paymentId + '/verify-otp',
    { otp: issued.code },
    crypto.randomUUID(),
  );
  assert.equal(verified.status, 202);
  await eventually(
    async () => {
      const res = await fetch(client.base, {
        headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 200 || res.headers.get('x-read-source') !== 'read-db') return false;
      const body = await res.json();
      return body.items[0]?.paymentId === issued.paymentId && body.items[0]?.status === 'SUCCEEDED';
    },
    'Expected projected case in MongoDB prior to rebuild',
    25_000,
  );

  const beforeGen = Number(
    compose(
      'exec',
      '-T',
      'banking-read-mongo',
      'mongosh',
      '--quiet',
      '--eval',
      `String(db.getSiblingDB("banking_read").payer_projection_watermarks.findOne({ _id: ${JSON.stringify(fixture.payerId)} })?.generation ?? 0)`,
    ),
  );
  assert.ok(beforeGen >= 1, 'Expected initial watermark generation >= 1');

  const rebuildOut = compose(
    'exec',
    '-T',
    'banking',
    'node',
    'dist/apps/banking/src/rebuild-read-model.js',
  );
  const summary = JSON.parse(rebuildOut);
  assert.ok(summary.customers >= 1);
  assert.equal(summary.students, 0);
  assert.equal(summary.tuitions, 0);
  assert.ok(summary.paymentStatuses >= 1);
  assert.ok(summary.paymentHistories >= 1);

  const afterGen = Number(
    compose(
      'exec',
      '-T',
      'banking-read-mongo',
      'mongosh',
      '--quiet',
      '--eval',
      `String(db.getSiblingDB("banking_read").payer_projection_watermarks.findOne({ _id: ${JSON.stringify(fixture.payerId)} })?.generation ?? 0)`,
    ),
  );
  assert.equal(afterGen, beforeGen + 1);

  const afterRes = await fetch(client.base, {
    headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(afterRes.status, 200);
  assert.equal(afterRes.headers.get('x-read-source'), 'read-db');
  const afterBody = await afterRes.json();
  assert.equal(afterBody.items[0].paymentId, issued.paymentId);
  assert.equal(afterBody.items[0].enrichmentSource, 'CONSOLIDATED_MONGO');
});

test('Kafka poison pills route to projector and email DLQs without blocking subsequent events', async () => {
  const token = crypto.randomUUID();
  const projJsonKey = `poison-json-${token}`;
  const projSchemaKey = `poison-schema-${token}`;
  const emailPoisonKey = `poison-email-${token}`;

  const badJsonRaw = `{not-json:${token}`;
  const badSchemaRaw = JSON.stringify({ malformed: true, poisonId: token });
  const badEmailRaw = `{not-email-json:${token}`;

  const produceScript = `
    import { KafkaJS } from '@confluentinc/kafka-javascript';
    const { Kafka, logLevel } = KafkaJS;
    const [raw] = process.argv.slice(1);
    const input = JSON.parse(raw);
    const kafka = new Kafka({
      kafkaJS: {
        clientId: 'dlq-test-producer',
        brokers: process.env.KAFKA_BROKERS.split(',').map((s) => s.trim()).filter(Boolean),
        logLevel: logLevel.NOTHING,
      },
    });
    const producer = kafka.producer({ kafkaJS: { allowAutoTopicCreation: false } });
    await producer.connect();
    try {
      await producer.send({
        topic: 'banking.payment.events.v1',
        messages: [
          { key: input.projJsonKey, value: input.badJsonRaw },
          { key: input.projSchemaKey, value: input.badSchemaRaw },
        ],
      });
      await producer.send({
        topic: 'banking.email.requests.v1',
        messages: [{ key: input.emailPoisonKey, value: input.badEmailRaw }],
      });
    } finally {
      await producer.disconnect();
    }
  `;

  compose(
    'exec',
    '-T',
    'banking',
    'node',
    '--input-type=module',
    '-e',
    produceScript,
    JSON.stringify({
      projJsonKey,
      projSchemaKey,
      emailPoisonKey,
      badJsonRaw,
      badSchemaRaw,
      badEmailRaw,
    }),
  );

  const consumeScript = `
    import { KafkaJS } from '@confluentinc/kafka-javascript';
    const { Kafka, logLevel } = KafkaJS;
    const expectedPairs = new Set(JSON.parse(process.argv[1]));
    const kafka = new Kafka({
      kafkaJS: {
        clientId: 'dlq-test-consumer',
        brokers: process.env.KAFKA_BROKERS.split(',').map((s) => s.trim()).filter(Boolean),
        logLevel: logLevel.NOTHING,
      },
    });
    const consumer = kafka.consumer({
      kafkaJS: {
        groupId: 'dlq-verify-' + Date.now() + '-' + Math.random().toString(16).slice(2),
        allowAutoTopicCreation: false,
        fromBeginning: true,
      },
    });
    const matched = { projector: [], email: [] };
    const seen = new Set();
    let doneResolve;
    let doneReject;
    const done = new Promise((resolve, reject) => {
      doneResolve = resolve;
      doneReject = reject;
    });
    const timer = setTimeout(() => {
      doneReject(new Error('Timed out waiting for DLQ records. Seen: ' + [...seen].join(',')));
    }, 22000);
    await consumer.connect();
    await consumer.subscribe({ topics: ['banking.projector.dlq.v1', 'banking.email.dlq.v1'] });
    await consumer.run({
      eachMessage: async ({ topic, message }) => {
        if (!message.value) return;
        const payload = JSON.parse(message.value.toString('utf8'));
        const pair = payload.rawKey ? topic + ':' + payload.rawKey : '';
        if (!pair || !expectedPairs.has(pair) || seen.has(pair)) {
          return;
        }
        seen.add(pair);
        if (topic === 'banking.projector.dlq.v1') matched.projector.push(payload);
        if (topic === 'banking.email.dlq.v1') matched.email.push(payload);
        if (seen.size === expectedPairs.size) {
          clearTimeout(timer);
          doneResolve();
        }
      },
    });
    try {
      await done;
      process.stdout.write(JSON.stringify(matched) + '\\n');
    } finally {
      clearTimeout(timer);
      await consumer.disconnect();
    }
  `;

  const dlqOutput = compose(
    'exec',
    '-T',
    'banking',
    'node',
    '--input-type=module',
    '-e',
    consumeScript,
    JSON.stringify([
      'banking.projector.dlq.v1:' + projJsonKey,
      'banking.projector.dlq.v1:' + projSchemaKey,
      'banking.projector.dlq.v1:' + emailPoisonKey,
      'banking.email.dlq.v1:' + emailPoisonKey,
    ]),
  );
  const dlq = JSON.parse(dlqOutput);
  assert.equal(dlq.projector.length, 3);
  assert.equal(dlq.email.length, 1);

  const jsonDlq = dlq.projector.find((item) => item.rawKey === projJsonKey);
  assert.ok(jsonDlq);
  assert.equal(jsonDlq.schemaVersion, 1);
  assert.equal(jsonDlq.sourceTopic, 'banking.payment.events.v1');
  assert.equal(jsonDlq.reason, 'Malformed JSON payload on projector topic');
  assert.equal(jsonDlq.rawValue, badJsonRaw);
  assert.match(jsonDlq.failedAtUs, /Z$/);

  const schemaDlq = dlq.projector.find((item) => item.rawKey === projSchemaKey);
  assert.ok(schemaDlq);
  assert.equal(schemaDlq.schemaVersion, 1);
  assert.equal(schemaDlq.sourceTopic, 'banking.payment.events.v1');
  assert.equal(schemaDlq.reason, 'Payload failed ConsolidatedProjectionEvent validation');
  assert.equal(schemaDlq.rawValue, badSchemaRaw);

  const projEmailDlq = dlq.projector.find((item) => item.rawKey === emailPoisonKey);
  assert.ok(projEmailDlq);
  assert.equal(projEmailDlq.sourceTopic, 'banking.email.requests.v1');
  assert.equal(projEmailDlq.rawValue, badEmailRaw);

  const emailDlq = dlq.email[0];
  assert.equal(emailDlq.schemaVersion, 1);
  assert.equal(emailDlq.sourceTopic, 'banking.email.requests.v1');
  assert.equal(emailDlq.attempts, 0);
  assert.equal(emailDlq.rawKey, emailPoisonKey);
  assert.equal(emailDlq.rawValue, badEmailRaw);
  assert.ok(emailDlq.reason.length > 0);

  const runningServices = compose('ps', '--status', 'running', '--services').split(/\r?\n/);
  assert.ok(runningServices.includes('banking-projector'));
  assert.ok(runningServices.includes('banking-notification-worker'));

  // Confirm healthy messages behind the poison pills continue processing without head-of-line blocking
  const fixture = paymentFixture();
  const client = await paymentClient(fixture);
  const issued = await client.issue();
  const verified = await client.command(
    '/' + issued.paymentId + '/verify-otp',
    { otp: issued.code },
    crypto.randomUUID(),
  );
  assert.equal(verified.status, 202);
  await eventually(
    async () => {
      const res = await fetch(client.base, {
        headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 200 || res.headers.get('x-read-source') !== 'read-db') return false;
      const body = await res.json();
      return (
        body.items[0]?.paymentId === issued.paymentId &&
        body.items[0]?.status === 'SUCCEEDED' &&
        body.items[0]?.enrichmentSource === 'CONSOLIDATED_MONGO' &&
        body.items[0]?.receiptDeliveryStatus === 'ACCEPTED_BY_SMTP'
      );
    },
    'Expected healthy payment and receipt behind poison pills to project into MongoDB',
    25_000,
  );
});

test('Debezium captures heartbeat table in filtered publication and advances replication slot LSN on uncaptured WAL', async () => {
  const pubTables = sql(
    'banking-db',
    "SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_publication_tables WHERE pubname = 'debezium_outbox_pub'",
  );
  assert.equal(pubTables, 'debezium_heartbeat,outbox_events');

  const slotActive = sql(
    'banking-db',
    "SELECT active::text || '|' || plugin FROM pg_replication_slots WHERE slot_name = 'debezium_outbox_slot'",
  );
  assert.equal(slotActive, 'true|pgoutput');

  const outboxCountBefore = Number(sql('banking-db', 'SELECT COUNT(*) FROM outbox_events'));
  const heartbeatBefore = sql(
    'banking-db',
    'SELECT extract(epoch from last_heartbeat)::text FROM public.debezium_heartbeat WHERE id = 1',
  );

  // Generate WAL activity exclusively in an uncaptured table (customers), without touching outbox_events.
  const targetWalLsn = sql(
    'banking-db',
    "WITH touched AS (UPDATE customers SET phone = phone WHERE username = 'demo') SELECT pg_current_wal_lsn()::text;",
  );

  // Wait across Kafka Connect's offset flush window for Debezium's 10s heartbeat WAL event to advance confirmed_flush_lsn past targetWalLsn.
  await eventually(
    async () => {
      const check = sql(
        'banking-db',
        `SELECT (pg_wal_lsn_diff(confirmed_flush_lsn, '${targetWalLsn}') >= 0)::text || '|' || extract(epoch from h.last_heartbeat)::text
         FROM pg_replication_slots s
         CROSS JOIN public.debezium_heartbeat h
         WHERE s.slot_name = 'debezium_outbox_slot' AND h.id = 1`,
      );
      const [advanced, heartbeatAfter] = check.split('|');
      return advanced === 'true' && Number(heartbeatAfter) > Number(heartbeatBefore);
    },
    `Expected debezium_outbox_slot.confirmed_flush_lsn to advance past ${targetWalLsn} via heartbeat`,
    80_000,
  );

  const outboxCountAfter = Number(sql('banking-db', 'SELECT COUNT(*) FROM outbox_events'));
  assert.equal(
    outboxCountAfter,
    outboxCountBefore,
    'LSN advancement test must not rely on outbox_events writes',
  );

  const statusRes = await request(
    'debezium-connect',
    '/connectors/banking-outbox-connector/status',
  );
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.connector.state, 'RUNNING');
  assert.equal(status.tasks[0]?.state, 'RUNNING');

  const rawTopicCheck = compose(
    'exec',
    '-T',
    'kafka',
    '/opt/kafka/bin/kafka-topics.sh',
    '--bootstrap-server',
    'kafka:9092',
    '--list',
  ).split(/\r?\n/);
  assert.ok(rawTopicCheck.includes('__debezium-heartbeat.ibanking'));
  assert.ok(
    !rawTopicCheck.includes('ibanking.public.debezium_heartbeat'),
    'Raw heartbeat table records must be dropped by Filter SMT rather than creating an extra topic',
  );
});
