import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, before, test } from 'node:test';
import {
  compose,
  endpoint,
  eventually,
  operations,
  restart,
  sql,
  withSqlBarrier,
} from './support/compose.mjs';
import {
  obligationFixture,
  payerFixture,
  paymentClient,
  paymentFixture,
} from './support/payments.mjs';

const callbackPath = '/internal/v1/university/tuition-outcomes';
const worker = readFileSync(new URL('./support/settlement-worker.mjs', import.meta.url), 'utf8');
const bankDb = 'banking-db';
const universityDb = 'university-db';
let partner;
let faultUrl;

before(() => {
  const config = JSON.parse(compose('config', '--format', 'json'));
  assert.match(
    config.name,
    /^ibanking-phase[67](?:-|$)/,
    'Use a dedicated fault-test Compose project',
  );
  assert.ok(config.services['settlement-proxy'], 'Load tests/compose.faults.yaml');
  faultUrl = endpoint('settlement-proxy', '/__faults');
  partner = config.services.university.environment;
});

afterEach(async () => {
  if (faultUrl) await control('DELETE');
});

async function control(method, body) {
  const response = await fetch(faultUrl, {
    method,
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function confirmationPath(id) {
  return '/v1/banks/' + partner.PARTNER_BANK_ID + '/tuition-confirmations/' + id;
}

function callbackKey(id) {
  return 'POST ' + callbackPath + '#' + id;
}

async function fault(key, mode) {
  await control('POST', { key, mode });
}

function runWorker(service, operation, ...ids) {
  const task = new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [
        'compose',
        '--env-file',
        '.env',
        'exec',
        '-T',
        service,
        'node',
        '--input-type=module',
        '-',
        service,
        operation,
        ...ids,
      ],
      { timeout: 35_000 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stdout + stderr, { cause: error })) : resolve(),
    );
    child.stdin.end(worker);
  });
  // The caller joins the worker after releasing its database barrier.
  task.catch(() => {});
  return task;
}

function waitOnLock(service, statement, count = 1) {
  return eventually(
    () =>
      Number(
        sql(
          service,
          `SELECT count(*) FROM pg_stat_activity
    WHERE state = 'active' AND wait_event_type = 'Lock' AND (${statement})`,
        ),
      ) >= count,
    'Expected ' + count + ' PostgreSQL lock waiter(s) for ' + statement,
    8000,
  );
}

function publicGet(client, url) {
  return fetch(url, {
    headers: { authorization: 'Bearer ' + client.accessToken, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
}

async function authorize(client, { paymentId, code }) {
  const response = await client.command(
    '/' + paymentId + '/verify-otp',
    { otp: code },
    crypto.randomUUID(),
  );
  assert.equal(response.status, 202);
  assert.equal((await response.json()).status, 'PROCESSING');
}

async function prepare() {
  const fixture = paymentFixture();
  const client = await paymentClient(fixture);
  const attempt = await client.issue();
  return { ...fixture, ...attempt, client };
}

function state(id) {
  return sql(
    bankDb,
    `SELECT status || coalesce(':' || failure_code, '') FROM payments WHERE id = '${id}'`,
  );
}

function balance(id) {
  return sql(
    bankDb,
    `SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '${id}'`,
  );
}

function effects(id) {
  return JSON.parse(
    sql(
      bankDb,
      `SELECT json_build_object(
    'holds', (SELECT count(*) FROM holds WHERE payment_id = '${id}'),
    'guards', (SELECT count(*) FROM obligation_guards WHERE payment_id = '${id}'),
    'journals', (SELECT count(*) FROM journals WHERE payment_id = '${id}'),
    'resolve', (SELECT count(*) FROM outbox WHERE payment_id = '${id}' AND operation = 'RESOLVE'),
    'receipts', (SELECT count(*) FROM outbox WHERE payment_id = '${id}' AND operation = 'RECEIPT'))`,
    ),
  );
}

async function assertCapture(payment) {
  await eventually(
    () => state(payment.paymentId) === 'SUCCEEDED',
    'Banking capture was not committed',
  );
  assert.equal(balance(payment.accountId), '200000:0');
  assert.deepEqual(effects(payment.paymentId), {
    holds: 1,
    guards: 1,
    journals: 1,
    resolve: 1,
    receipts: 1,
  });
  assert.equal(
    sql(
      bankDb,
      `SELECT h.status || ':' || count(e.*) || ':' || sum(e.signed_amount_vnd)
    FROM holds h JOIN journals j USING (payment_id) JOIN journal_entries e ON e.journal_id = j.id
    WHERE h.payment_id = '${payment.paymentId}' GROUP BY h.status`,
    ),
    'CAPTURED:2:0',
  );
  assert.equal(
    sql(
      bankDb,
      `SELECT a.role || ':' ||
    CASE WHEN a.role = 'PAYER' THEN a.id || ':' ELSE '' END || e.signed_amount_vnd
    FROM journals j JOIN journal_entries e ON e.journal_id = j.id JOIN accounts a ON a.id = e.account_id
    WHERE j.payment_id = '${payment.paymentId}' ORDER BY a.role`,
    ),
    'PAYER:' + payment.accountId + ':-800000\nTUITION_POSTING:800000',
  );
  assert.equal(
    sql(
      universityDb,
      `SELECT o.status || ':' || s.payment_id FROM obligations o
    JOIN settlements s ON s.obligation_id = o.id WHERE o.id = '${payment.invoiceId}'`,
    ),
    'PAID:' + payment.paymentId,
  );
  const history = await publicGet(payment.client, payment.client.base);
  assert.equal(history.status, 200);
  assert.deepEqual(
    (await history.json()).items.map((item) => item.paymentId),
    [payment.paymentId],
  );
}

for (const scenario of [
  { name: 'TC-CON-01 same account', sameAccount: true, failure: 'INSUFFICIENT_FUNDS' },
  { name: 'TC-CON-02 same obligation', sameAccount: false, failure: 'OBLIGATION_IN_PROGRESS' },
]) {
  test(scenario.name + ' permits only one guarded hold and one capture', async () => {
    const first = await prepare();
    const secondFixture = scenario.sameAccount
      ? { ...first, ...obligationFixture() }
      : { ...first, ...payerFixture() };
    const { studentId, invoiceId, acceptedTermsVersion } = secondFixture;
    const client = scenario.sameAccount ? first.client : await paymentClient(secondFixture);
    const second = {
      ...secondFixture,
      ...(await client.issue({ studentId, invoiceId, acceptedTermsVersion })),
      client,
    };
    const payments = [first, second];
    const quotedIds = (items, field) => items.map((item) => "'" + item[field] + "'").join(',');
    let extra;
    let winner;
    let loser;
    try {
      await withSqlBarrier(
        universityDb,
        `SELECT id FROM obligations WHERE id IN (${quotedIds(payments, 'invoiceId')}) ORDER BY id FOR UPDATE;`,
        async () => {
          await withSqlBarrier(
            bankDb,
            `SELECT id FROM accounts WHERE id IN (${quotedIds(payments, 'accountId')}) ORDER BY id FOR UPDATE;`,
            async () => {
              extra = runWorker('banking', 'REVALIDATE', first.paymentId, second.paymentId);
              await Promise.all(payments.map((payment) => authorize(payment.client, payment)));
              await waitOnLock(
                bankDb,
                "query LIKE 'UPDATE accounts SET reserved_vnd%' OR query LIKE 'INSERT INTO obligation_guards%'",
                2,
              );
            },
          );
          await eventually(
            () =>
              payments.some((payment) => state(payment.paymentId) === 'FAILED:' + scenario.failure),
            'The competing attempt did not fail while the winning hold was active',
          );
          loser = payments.find(
            (payment) => state(payment.paymentId) === 'FAILED:' + scenario.failure,
          );
          winner = payments.find((payment) => payment !== loser);
          assert.equal(state(winner.paymentId), 'AWAITING_UNIVERSITY');
          assert.equal(balance(winner.accountId), '1000000:800000');
          assert.deepEqual(effects(loser.paymentId), {
            holds: 0,
            guards: 0,
            journals: 0,
            resolve: 0,
            receipts: 0,
          });
          const wallet = await publicGet(
            winner.client,
            new URL('/api/v1/wallet', winner.client.base),
          );
          assert.deepEqual(await wallet.json(), {
            postedBalanceVnd: '1000000',
            availableBalanceVnd: '200000',
          });
          if (!scenario.sameAccount) assert.equal(balance(loser.accountId), '1000000:0');
        },
      );
    } finally {
      await extra;
    }
    await assertCapture(winner);
    assert.equal(state(loser.paymentId), 'FAILED:' + scenario.failure);
    if (scenario.sameAccount) {
      assert.equal(
        sql(universityDb, `SELECT status FROM obligations WHERE id = '${loser.invoiceId}'`),
        'OPEN',
      );
    } else {
      assert.equal(balance(loser.accountId), '1000000:0');
      const history = await publicGet(loser.client, loser.client.base);
      assert.deepEqual(await history.json(), { items: [], nextCursor: null });
    }
  });
}

function requestUniversity(id, body, action = '') {
  return fetch(endpoint('university', confirmationPath(id) + action), {
    method: body ? 'PUT' : 'GET',
    headers: {
      authorization: 'Bearer ' + partner.BANK_PARTNER_TOKEN,
      'content-type': 'application/json',
      connection: 'close',
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(12_000),
  });
}

function envelope(invoiceId, expiresInMs = 7000) {
  return {
    obligationId: invoiceId,
    expectedVersion: '1',
    amountVnd: '800000',
    currency: 'VND',
    acceptUntil: new Date(Date.now() + expiresInMs).toISOString(),
  };
}

async function expectOutcome(response, status, outcome) {
  assert.equal(response.status, status);
  const result = await response.json();
  assert.equal(result.outcome, outcome);
  return result;
}

test('TC-CON-03 University independently admits two keys but accepts exactly one settlement', async () => {
  const { invoiceId } = obligationFixture();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  let submission;
  let extra;
  try {
    await withSqlBarrier(
      universityDb,
      `SELECT id FROM obligations WHERE id = '${invoiceId}' FOR UPDATE;`,
      async () => {
        submission = envelope(invoiceId, 20_000);
        extra = runWorker('university', 'DECIDE', ...ids);
        await Promise.all(
          ids.map(async (id) =>
            expectOutcome(await requestUniversity(id, submission), 202, 'QUEUED'),
          ),
        );
        await waitOnLock(
          universityDb,
          "query LIKE 'SELECT %FROM obligations WHERE id = $1 FOR UPDATE'",
          2,
        );
      },
    );
  } finally {
    await extra;
  }
  const outcomes = await Promise.all(ids.map(async (id) => (await requestUniversity(id)).json()));
  assert.deepEqual(outcomes.map((result) => result.outcome).sort(), ['ACCEPTED', 'REJECTED']);
  assert.equal(outcomes.find((result) => result.outcome === 'REJECTED').code, 'ALREADY_PAID');
  const replays = await Promise.all(
    ids.map(async (id) => (await requestUniversity(id, submission)).json()),
  );
  assert.deepEqual(replays, outcomes);
  assert.equal(
    sql(universityDb, `SELECT count(*) FROM settlements WHERE obligation_id = '${invoiceId}'`),
    '1',
  );
});

function waitUntilCutoff(submission) {
  return eventually(
    () =>
      sql(universityDb, `SELECT clock_timestamp() >= '${submission.acceptUntil}'::timestamptz`) ===
      't',
    'University cutoff did not elapse',
  );
}

test('early closure leaves a queued operation intact, then closure fences its delayed decision worker', async () => {
  const blocker = obligationFixture();
  const { invoiceId } = obligationFixture();
  const blockedId = crypto.randomUUID();
  const id = crypto.randomUUID();
  let submission;
  let closed;
  await withSqlBarrier(
    universityDb,
    `SELECT id FROM obligations WHERE id = '${blocker.invoiceId}' FOR UPDATE;`,
    async () => {
      await expectOutcome(
        await requestUniversity(blockedId, envelope(blocker.invoiceId, 30_000)),
        202,
        'QUEUED',
      );
      await waitOnLock(
        universityDb,
        "query LIKE 'SELECT %FROM obligations WHERE id = $1 FOR UPDATE'",
      );
      submission = envelope(invoiceId, 4000);
      await expectOutcome(await requestUniversity(id, submission), 202, 'QUEUED');
      const early = await requestUniversity(id, submission, '/closure');
      assert.equal(early.status, 409);
      assert.equal((await early.json()).code, 'TOO_EARLY');
      await expectOutcome(await requestUniversity(id), 200, 'QUEUED');
      await waitUntilCutoff(submission);
      closed = await expectOutcome(
        await requestUniversity(id, submission, '/closure'),
        200,
        'CLOSED',
      );
    },
  );
  await eventually(
    () =>
      sql(
        universityDb,
        `SELECT status FROM work
    WHERE payment_id = '${id}' AND operation = 'DECIDE'`,
      ) === 'DONE',
    'Delayed decision work did not replay',
  );
  assert.deepEqual(await (await requestUniversity(id, submission)).json(), closed);
  assert.equal(
    sql(universityDb, `SELECT status FROM obligations WHERE id = '${invoiceId}'`),
    'OPEN',
  );
  assert.equal(
    sql(universityDb, `SELECT count(*) FROM settlements WHERE payment_id = '${id}'`),
    '0',
  );
});

test('University samples the cutoff after waiting for the obligation row', async () => {
  const { invoiceId } = obligationFixture();
  const id = crypto.randomUUID();
  await withSqlBarrier(
    universityDb,
    `SELECT id FROM obligations WHERE id = '${invoiceId}' FOR UPDATE;`,
    async () => {
      const submission = envelope(invoiceId, 4000);
      await expectOutcome(await requestUniversity(id, submission), 202, 'QUEUED');
      await waitOnLock(
        universityDb,
        "query LIKE 'SELECT %FROM obligations WHERE id = $1 FOR UPDATE'",
      );
      assert.equal(
        sql(universityDb, `SELECT clock_timestamp() < '${submission.acceptUntil}'::timestamptz`),
        't',
      );
      await waitUntilCutoff(submission);
    },
  );
  await eventually(async () => (await (await requestUniversity(id)).json()).outcome === 'CLOSED');
  assert.equal(
    sql(universityDb, `SELECT status FROM obligations WHERE id = '${invoiceId}'`),
    'OPEN',
  );
  assert.equal(
    sql(universityDb, `SELECT count(*) FROM settlements WHERE payment_id = '${id}'`),
    '0',
  );
});

for (const rollback of [false, true]) {
  test(
    rollback
      ? 'rolling back an in-flight acceptance permits authoritative closure'
      : 'a pre-cutoff University decision commits after cutoff and wins against close',
    async () => {
      const { invoiceId } = obligationFixture();
      const id = crypto.randomUUID();
      let closing;
      let submission;
      try {
        // University has already checked its clock and updated PAID when it reaches this blocked insert.
        await withSqlBarrier(universityDb, 'LOCK TABLE settlements IN SHARE MODE;', async () => {
          submission = envelope(invoiceId, 4500);
          await expectOutcome(await requestUniversity(id, submission), 202, 'QUEUED');
          await waitOnLock(universityDb, "query LIKE 'INSERT INTO settlements%'");
          await waitUntilCutoff(submission);
          closing = requestUniversity(id, submission, '/closure');
          closing.catch(() => {});
          await waitOnLock(
            universityDb,
            "query LIKE 'SELECT %FROM confirmation_operations WHERE bank_id = $1 AND payment_id = $2 FOR UPDATE'",
          );
          if (rollback) {
            assert.equal(
              sql(
                universityDb,
                `SELECT pg_cancel_backend(pid) FROM pg_stat_activity
            WHERE state = 'active' AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO settlements%'`,
              ),
              't',
            );
          }
        });
        const expected = rollback ? 'CLOSED' : 'ACCEPTED';
        const result = await expectOutcome(await closing, 200, expected);
        assert.deepEqual(await (await requestUniversity(id)).json(), result);
        if (!rollback) assert.ok(result.recordedAt < submission.acceptUntil);
        assert.equal(
          sql(universityDb, `SELECT status FROM obligations WHERE id = '${invoiceId}'`),
          rollback ? 'OPEN' : 'PAID',
        );
        assert.equal(
          sql(universityDb, `SELECT count(*) FROM settlements WHERE payment_id = '${id}'`),
          rollback ? '0' : '1',
        );
        assert.equal(
          sql(
            universityDb,
            `SELECT count(*) FROM work WHERE payment_id = '${id}' AND operation = 'CALLBACK'`,
          ),
          '1',
        );
      } finally {
        await closing?.catch(() => {});
      }
    },
  );
}

function stopBanking() {
  compose('kill', '--signal', 'SIGKILL', 'banking');
}

test('Banking crash before hold commit rolls back reservation, guard and dispatch together', async () => {
  const payment = await prepare();
  try {
    await withSqlBarrier(bankDb, 'LOCK TABLE holds IN SHARE MODE;', async () => {
      await authorize(payment.client, payment);
      await waitOnLock(bankDb, "query LIKE 'INSERT INTO holds%'");
      stopBanking();
      assert.equal(state(payment.paymentId), 'PROCESSING');
      assert.equal(balance(payment.accountId), '1000000:0');
      assert.deepEqual(effects(payment.paymentId), {
        holds: 0,
        guards: 0,
        journals: 0,
        resolve: 0,
        receipts: 0,
      });
    });
  } finally {
    restart('banking');
  }
  await assertCapture(payment);
});

test('Banking recovers a committed hold and dispatch permission after dying before submit', async () => {
  const payment = await prepare();
  const path = confirmationPath(payment.paymentId);
  await fault('GET ' + path, 'drop-request');
  const pinned = () =>
    sql(
      bankDb,
      `SELECT request_envelope || ':' || request_fingerprint
    FROM payments WHERE id = '${payment.paymentId}' AND dispatch_permitted_at IS NOT NULL`,
    );
  let original;
  try {
    await authorize(payment.client, payment);
    await eventually(async () => (await control('GET'))['GET ' + path].droppedRequests > 0);
    original = pinned();
    assert.ok(original);
    assert.equal(balance(payment.accountId), '1000000:800000');
    stopBanking();
    assert.equal((await requestUniversity(payment.paymentId)).status, 404);
    assert.equal(state(payment.paymentId), 'AWAITING_UNIVERSITY');
    assert.deepEqual(effects(payment.paymentId), {
      holds: 1,
      guards: 1,
      journals: 0,
      resolve: 1,
      receipts: 0,
    });
  } finally {
    await fault('GET ' + path, 'forward');
    restart('banking');
  }
  await assertCapture(payment);
  assert.equal(pinned(), original);
});

test('Banking crash during journal posting rolls back the capture and recovers from durable acceptance', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  try {
    await withSqlBarrier(bankDb, 'LOCK TABLE journal_entries IN SHARE MODE;', async () => {
      await authorize(payment.client, payment);
      // The posting function updates the balance and creates the journal header before writing the entries.
      await eventually(
        () =>
          sql(
            bankDb,
            `SELECT count(*) FROM pg_locks WHERE NOT granted
        AND relation = 'journal_entries'::regclass AND mode = 'RowExclusiveLock'`,
          ) === '1',
        'Capture did not reach its blocked journal entries',
      );
      stopBanking();
      assert.equal(
        sql(universityDb, `SELECT outcome FROM confirmation_operations WHERE payment_id = '${id}'`),
        'ACCEPTED',
      );
      assert.equal(state(id), 'AWAITING_UNIVERSITY');
      assert.equal(balance(payment.accountId), '1000000:800000');
      assert.deepEqual(effects(id), { holds: 1, guards: 1, journals: 0, resolve: 1, receipts: 0 });
    });
  } finally {
    restart('banking');
  }
  await assertCapture(payment);
});

function sendCallback(message, token = partner.UNIVERSITY_CALLBACK_TOKEN) {
  return fetch(endpoint('banking', callbackPath), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      connection: 'close',
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(5000),
  });
}

function storedCallback(id) {
  return JSON.parse(
    sql(
      universityDb,
      `SELECT json_build_object('eventId', w.id, 'result', o.result)
    FROM work w JOIN confirmation_operations o USING (bank_id, payment_id)
    WHERE w.payment_id = '${id}' AND w.operation = 'CALLBACK'`,
    ),
  );
}

test('lost 202, lost callback, and lost callback acknowledgment recover without another posting', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const put = 'PUT ' + confirmationPath(id);
  const callback = callbackKey(id);
  await fault(put, 'drop-response');
  await fault(callback, 'drop-request');
  await authorize(payment.client, payment);
  await assertCapture(payment);
  await eventually(async () => (await control('GET'))[callback].droppedRequests > 0);
  const drops = (await control('GET'))[put];
  assert.deepEqual(drops.statuses, [202]);
  assert.equal(drops.droppedResponses, 1);
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM university_inbox WHERE payment_id = '${id}'`),
    '0',
  );

  const message = storedCallback(id);
  assert.equal((await sendCallback(message, 'invalid-test-token')).status, 401);
  const changed = { ...message, result: { ...message.result, settlementId: crypto.randomUUID() } };
  assert.equal((await sendCallback(changed)).status, 409);
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM university_inbox WHERE payment_id = '${id}'`),
    '0',
  );

  await fault(callback, 'drop-response');
  await eventually(async () => (await control('GET'))[callback].droppedResponses > 0);
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM university_inbox WHERE payment_id = '${id}'`),
    '1',
  );
  await fault(callback, 'forward');
  await eventually(
    () =>
      sql(
        universityDb,
        `SELECT status FROM work WHERE payment_id = '${id}' AND operation = 'CALLBACK'`,
      ) === 'DONE',
  );
  assert.equal((await sendCallback(message)).status, 204);
  await assertCapture(payment);
});

test('callback and inquiry contend on one capture that survives a crash after the callback acknowledgment is lost', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const inquiry = 'GET ' + confirmationPath(id);
  const callback = callbackKey(id);
  await fault(inquiry, 'drop-request');
  await fault(callback, 'drop-response');
  try {
    await authorize(payment.client, payment);
    await eventually(() => state(id) === 'AWAITING_UNIVERSITY');
    await withSqlBarrier(
      bankDb,
      `SELECT id FROM accounts WHERE id = '${payment.accountId}' FOR UPDATE;`,
      async () => {
        await fault(inquiry, 'forward');
        await waitOnLock(bankDb, "query LIKE 'UPDATE accounts SET posted_balance_vnd%'");
        await waitOnLock(
          bankDb,
          `query LIKE 'SELECT id AS "paymentId", obligation_id%' AND query LIKE '%FOR UPDATE%'`,
        );
        assert.equal(state(id), 'AWAITING_UNIVERSITY');
        assert.equal(balance(payment.accountId), '1000000:800000');
      },
    );
    await assertCapture(payment);
    await eventually(async () => (await control('GET'))[callback].droppedResponses > 0);
    stopBanking();
  } finally {
    await fault(callback, 'forward');
    restart('banking');
  }
  await eventually(
    () =>
      sql(
        universityDb,
        `SELECT status FROM work WHERE payment_id = '${id}' AND operation = 'CALLBACK'`,
      ) === 'DONE',
  );
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM university_inbox WHERE payment_id = '${id}'`),
    '1',
  );
  await assertCapture(payment);
});

test('a University outage past the cutoff retains funds until authoritative closure, even if its reply is lost', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const path = confirmationPath(id);
  const inquiry = 'GET ' + path;
  const close = 'PUT ' + path + '/closure';
  const callback = callbackKey(id);
  await fault(inquiry, 'drop-request');
  await fault(callback, 'drop-request');
  await fault(close, 'drop-response');
  await authorize(payment.client, payment);
  await eventually(
    () =>
      sql(
        bankDb,
        `SELECT count(*) FROM payments p JOIN outbox w ON w.payment_id = p.id
    WHERE p.id = '${id}' AND p.accept_until <= clock_timestamp() AND w.operation = 'RESOLVE' AND w.status = 'STALLED'`,
      ) === '1',
    'Expected an overdue hold and exhausted retry budget',
    28_000,
  );
  assert.equal(state(id), 'AWAITING_UNIVERSITY');
  assert.equal(balance(payment.accountId), '1000000:800000');
  assert.deepEqual(effects(id), { holds: 1, guards: 1, journals: 0, resolve: 1, receipts: 0 });
  const status = await publicGet(payment.client, payment.client.base.href + '/' + id);
  assert.equal((await status.json()).status, 'PROCESSING');
  assert.equal((await requestUniversity(id)).status, 404);

  await fault(inquiry, 'forward');
  const workId = sql(
    bankDb,
    `SELECT id FROM outbox WHERE payment_id = '${id}' AND operation = 'RESOLVE'`,
  );
  assert.ok(
    operations('banking', 'status').overdue.some(
      (item) => item.paymentId === id && item.workId === workId && item.workStatus === 'STALLED',
    ),
  );
  assert.deepEqual(
    operations('banking', 'redrive', workId, 'fault-suite', 'University connectivity restored'),
    { workId, rescheduled: true },
  );
  assert.equal(
    sql(bankDb, `SELECT actor FROM work_redrives WHERE work_id = '${workId}'`),
    'fault-suite',
  );
  await eventually(() => state(id) === 'FAILED:ACCEPTANCE_WINDOW_ELAPSED');
  assert.equal((await control('GET'))[close].droppedResponses, 1);
  assert.equal(balance(payment.accountId), '1000000:0');
  assert.deepEqual(effects(id), { holds: 1, guards: 0, journals: 0, resolve: 1, receipts: 0 });
  assert.equal(sql(bankDb, `SELECT status FROM holds WHERE payment_id = '${id}'`), 'RELEASED');
  assert.equal(
    sql(universityDb, `SELECT status FROM obligations WHERE id = '${payment.invoiceId}'`),
    'OPEN',
  );
  const history = await publicGet(payment.client, payment.client.base);
  assert.deepEqual(await history.json(), { items: [], nextCursor: null });
});

test('a reclaimed PostgreSQL work lease fences the original worker acknowledgment', async () => {
  const payment = await prepare();
  await runWorker('banking', 'TEST_LEASE_' + crypto.randomUUID(), payment.paymentId);
  assert.equal(state(payment.paymentId), 'PENDING_OTP');
  assert.equal(balance(payment.accountId), '1000000:0');
});

test('a real PostgreSQL deadlock rolls back the worker transaction and retries as new work', async () => {
  const payment = await prepare();
  const other = payerFixture();
  await runWorker(
    'banking',
    'TEST_DEADLOCK_' + crypto.randomUUID(),
    payment.paymentId,
    payment.accountId,
    other.accountId,
  );
  assert.equal(balance(payment.accountId), '1000000:0');
  assert.equal(balance(other.accountId), '1000000:0');
});

test('OTP verification is payer-scoped and the configured attempt limit locks the payment', async () => {
  const payment = await prepare();
  const outsider = await paymentClient(payerFixture());
  const path = '/' + payment.paymentId + '/verify-otp';
  const wrongPayer = await outsider.command(path, { otp: payment.code }, crypto.randomUUID());
  assert.equal(wrongPayer.status, 404);
  assert.equal((await wrongPayer.json()).error.code, 'PAYMENT_NOT_FOUND');
  const bankConfig = JSON.parse(compose('config', '--format', 'json')).services.banking.environment;
  const limit = Number(bankConfig.OTP_ATTEMPT_LIMIT);
  const wrongCode = payment.code === '000000' ? '000001' : '000000';
  for (let attempt = 1; attempt <= limit; attempt++) {
    const response = await payment.client.command(path, { otp: wrongCode }, crypto.randomUUID());
    assert.equal(response.status, attempt < limit ? 422 : 429);
    assert.equal(
      (await response.json()).error.code,
      attempt < limit ? 'OTP_INVALID' : 'OTP_ATTEMPTS_EXCEEDED',
    );
  }
  const blocked = await payment.client.command(path, { otp: payment.code }, crypto.randomUUID());
  assert.equal(blocked.status, 429);
  assert.equal(state(payment.paymentId), 'FAILED:OTP_ATTEMPTS_EXCEEDED');
  assert.equal(
    sql(
      bankDb,
      `SELECT status || ':' || failed_attempts FROM otp_challenges
    WHERE payment_id = '${payment.paymentId}'`,
    ),
    'LOCKED:' + limit,
  );
  assert.deepEqual(effects(payment.paymentId), {
    holds: 0,
    guards: 0,
    journals: 0,
    resolve: 0,
    receipts: 0,
  });
});

test('an OTP valid at request arrival expires while verification waits for its payment lock', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  let verifying;
  const query = `SELECT clock_timestamp() < expires_at FROM otp_challenges WHERE payment_id = '${id}'`;
  try {
    await withSqlBarrier(
      bankDb,
      `SELECT id FROM payments WHERE id = '${id}' FOR UPDATE;`,
      async () => {
        sql(
          bankDb,
          `UPDATE otp_challenges SET expires_at = clock_timestamp() + interval '4 seconds'
        WHERE payment_id = '${id}'`,
        );
        verifying = payment.client.command(
          '/' + id + '/verify-otp',
          { otp: payment.code },
          crypto.randomUUID(),
        );
        verifying.catch(() => {});
        await waitOnLock(bankDb, "query LIKE 'SELECT p.status, p.failure_code%FROM payments%'");
        assert.equal(sql(bankDb, query), 't');
        await eventually(() => sql(bankDb, query) === 'f', 'OTP did not reach its database expiry');
      },
    );
    const rejected = await verifying;
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).error.code, 'OTP_EXPIRED');
    assert.equal(state(id), 'EXPIRED');
    assert.equal(
      sql(bankDb, `SELECT status FROM otp_challenges WHERE payment_id = '${id}'`),
      'EXPIRED',
    );
    assert.deepEqual(effects(id), { holds: 0, guards: 0, journals: 0, resolve: 0, receipts: 0 });
  } finally {
    await verifying?.catch(() => {});
  }
});

test('a crash before revalidation enqueue rolls back OTP consumption and the replay record', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const key = crypto.randomUUID();
  const route = '/' + id + '/verify-otp';
  let request;
  try {
    await withSqlBarrier(bankDb, 'LOCK TABLE outbox IN SHARE MODE;', async () => {
      request = payment.client.command(route, { otp: payment.code }, key);
      request.catch(() => {});
      await waitOnLock(bankDb, "query LIKE 'INSERT INTO outbox%REVALIDATE%'");
      stopBanking();
      await assert.rejects(request);
      assert.equal(state(id), 'PENDING_OTP');
      assert.equal(
        sql(bankDb, `SELECT status FROM otp_challenges WHERE payment_id = '${id}'`),
        'ACTIVE',
      );
      assert.equal(
        sql(
          bankDb,
          `SELECT count(*) FROM operations WHERE payer_id = '${payment.payerId}' AND key = '${key}'`,
        ),
        '0',
      );
      assert.equal(sql(bankDb, `SELECT count(*) FROM outbox WHERE payment_id = '${id}'`), '0');
    });
  } finally {
    await request?.catch(() => {});
    restart('banking');
  }

  const recovered = await payment.client.command(route, { otp: payment.code }, key);
  assert.equal(recovered.status, 202);
  assert.deepEqual(await recovered.json(), { paymentId: id, status: 'PROCESSING' });
  await assertCapture(payment);
  assert.equal(
    sql(
      bankDb,
      `SELECT count(*) FROM outbox WHERE payment_id = '${id}' AND operation = 'REVALIDATE'`,
    ),
    '1',
  );
});
