import assert from 'node:assert/strict';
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
import { obligationFixture, paymentClient, paymentFixture } from './support/payments.mjs';
import { uuidv7 } from './support/uuid.mjs';

const bankDb = 'banking-db';
const tuitionDb = 'tuition-db';
const callbackPath = '/internal/v1/university/tuition-outcomes';
let partner;
let exportPath;
let proxyUrl;

before(() => {
  const config = JSON.parse(compose('config', '--format', 'json'));
  assert.match(
    config.name,
    /^ibanking-phase[67](?:-|$)/,
    'Use a dedicated fault-test Compose project',
  );
  assert.ok(config.services['settlement-proxy']);
  partner = config.services.tuition.environment;
  exportPath = '/v1/banks/' + partner.PARTNER_BANK_ID + '/tuition-confirmations';
  proxyUrl = endpoint('settlement-proxy', '/__faults');
});

afterEach(async () => {
  if (proxyUrl) await proxy('DELETE');
});

async function proxy(method, body) {
  const response = await fetch(proxyUrl, {
    method,
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function fault(key, mode) {
  return proxy('POST', { key, mode });
}

function tuition(path, options = {}) {
  const { body, token = partner.BANK_PARTNER_TOKEN } = options;
  return fetch(endpoint('tuition', path), {
    method: body ? 'PUT' : 'GET',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      connection: 'close',
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(12_000),
  });
}

async function exportPage(cursor) {
  const params = new URLSearchParams({ limit: '1' });
  if (cursor) params.set('cursor', cursor);
  const response = await tuition(exportPath + '?' + params);
  assert.equal(response.status, 200);
  return response.json();
}

async function collect(first) {
  const payments = [];
  for (let page = first, count = 0; count < 500; count++) {
    payments.push(...page.items.map((item) => item.paymentId));
    if (!page.nextCursor) return payments;
    page = await exportPage(page.nextCursor);
  }
  assert.fail('Tuition export did not terminate');
}

function expired(invoiceId) {
  return {
    obligationId: invoiceId,
    expectedVersion: '1',
    amountVnd: '800000',
    currency: 'VND',
    acceptUntil: new Date(Date.now() - 30_000).toISOString(),
  };
}

async function close(paymentId, envelope) {
  const response = await tuition(exportPath + '/' + paymentId + '/closure', { body: envelope });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).outcome, 'CLOSED');
}

test('Tuition export keeps its snapshot when a terminal transaction commits between pages', async () => {
  const envelope = expired(obligationFixture().invoiceId);
  const [first, second, late, contender] = Array.from({ length: 4 }, () => uuidv7());
  await close(first, envelope);
  await close(second, envelope);
  assert.equal((await tuition(exportPath, { token: 'wrong-token' })).status, 401);
  assert.equal((await tuition('/v1/banks/other/tuition-confirmations')).status, 403);
  assert.equal((await tuition(exportPath + '?cursor=broken')).status, 400);
  assert.equal((await tuition(exportPath + '?limit=101')).status, 400);

  const result = {
    outcome: 'CLOSED',
    bankId: partner.PARTNER_BANK_ID,
    paymentId: late,
    requestFingerprint: 'a'.repeat(64),
    recordedAt: new Date().toISOString(),
    code: 'ACCEPTANCE_WINDOW_ELAPSED',
  };
  let firstPage;
  let blocked;
  try {
    await withSqlBarrier(
      tuitionDb,
      `INSERT INTO confirmation_operations
      (bank_id,payment_id,fingerprint,accept_until,request_envelope,outcome,result)
      VALUES ('${result.bankId}','${late}','${result.requestFingerprint}','${envelope.acceptUntil}',
        '${JSON.stringify(envelope)}','CLOSED','${JSON.stringify(result)}');`,
      async () => {
        blocked = close(contender, envelope);
        blocked.catch(() => {});
        await eventually(
          () =>
            sql(
              tuitionDb,
              `SELECT count(*) FROM pg_stat_activity
        WHERE state = 'active' AND wait_event = 'advisory' AND query LIKE 'UPDATE confirmation_operations%'`,
            ) === '1',
          'The second terminal writer did not wait for export publication',
        );
        firstPage = await exportPage();
        assert.ok(firstPage.nextCursor);
      },
      { commit: true },
    );
    await blocked;
    const previousSnapshot = await collect(firstPage);
    assert.ok(previousSnapshot.includes(first) && previousSnapshot.includes(second));
    assert.ok(!previousSnapshot.includes(late) && !previousSnapshot.includes(contender));
    const refreshed = await collect(await exportPage());
    assert.deepEqual(refreshed.slice(-2), [late, contender]);
    assert.equal(new Set(refreshed).size, refreshed.length);
  } finally {
    await blocked?.catch(() => {});
  }
});

async function prepare() {
  const fixture = paymentFixture();
  const client = await paymentClient(fixture);
  return { ...fixture, ...(await client.issue()), client };
}

async function authorize(payment) {
  const result = await payment.client.command(
    '/' + payment.paymentId + '/verify-otp',
    { otp: payment.code },
    uuidv7(),
  );
  assert.equal(result.status, 202);
}

function status(paymentId) {
  return sql(bankDb, `SELECT status FROM payments WHERE id = '${paymentId}'`);
}

function work(service, table, id, operation) {
  return JSON.parse(
    sql(
      service,
      `SELECT json_build_object('workId', id, 'status', status, 'attempts', attempts)
    FROM ${table} WHERE payment_id = '${id}' AND operation = '${operation}'`,
    ) || 'null',
  );
}

async function capture(payment) {
  const id = payment.paymentId;
  await eventually(() => status(id) === 'SUCCEEDED', 'Banking did not commit capture');
  assert.equal(
    sql(
      bankDb,
      `SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '${payment.accountId}'`,
    ),
    '200000:0',
  );
  assert.equal(sql(bankDb, `SELECT count(*) FROM journals WHERE payment_id = '${id}'`), '1');
  assert.equal(
    sql(tuitionDb, `SELECT status FROM obligations WHERE id = '${payment.invoiceId}'`),
    'PAID',
  );
  const history = await fetch(payment.client.base, {
    headers: { authorization: 'Bearer ' + payment.client.accessToken, connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  assert.deepEqual(
    (await history.json()).items.map((item) => item.paymentId),
    [id],
  );
}

test('Banking reconciliation recovers missing delivery, and quarantine preserves contradictory evidence', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const callbackKey = 'POST ' + callbackPath + '#' + id;
  await fault('GET ' + exportPath + '/' + id, 'drop-terminal');
  await fault(callbackKey, 'drop-request');
  await authorize(payment);
  await eventually(
    () => work(bankDb, 'outbox', id, 'RESOLVE')?.status === 'STALLED',
    'Banking inquiry did not exhaust retries',
    28_000,
  );
  await eventually(
    () => work(tuitionDb, 'work', id, 'CALLBACK')?.status === 'STALLED',
    'Tuition callback did not exhaust retries',
    28_000,
  );
  assert.equal(status(id), 'AWAITING_UNIVERSITY');
  assert.equal(
    sql(tuitionDb, `SELECT outcome FROM confirmation_operations WHERE payment_id = '${id}'`),
    'ACCEPTED',
  );

  let page = operations('banking', 'reconcile', 'operations-suite');
  while (page.nextCursor)
    page = operations('banking', 'reconcile', 'operations-suite', page.nextCursor);
  await capture(payment);
  assert.equal(work(bankDb, 'outbox', id, 'RESOLVE').status, 'DONE');
  assert.ok(
    Number(
      sql(bankDb, "SELECT sum(matched) FROM reconciliation_pages WHERE actor = 'operations-suite'"),
    ) >= 1,
  );
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM university_inbox WHERE payment_id = '${id}'`),
    '0',
  );
  const repeated = operations('banking', 'reconcile', 'operations-suite');
  assert.ok(repeated.matched >= 1);

  const callback = work(tuitionDb, 'work', id, 'CALLBACK');
  await fault(callbackKey, 'forward');
  assert.deepEqual(
    operations('tuition', 'redrive', callback.workId, 'operations-suite', 'Partner restored'),
    { workId: callback.workId, rescheduled: true },
  );
  await eventually(() => work(tuitionDb, 'work', id, 'CALLBACK')?.status === 'DONE');
  assert.equal(
    sql(
      tuitionDb,
      `SELECT previous_attempts FROM work_redrives WHERE work_id = '${callback.workId}'`,
    ),
    String(callback.attempts),
  );
  const evidence = JSON.parse(
    sql(tuitionDb, `SELECT result FROM confirmation_operations WHERE payment_id = '${id}'`),
  );
  const contradiction = {
    eventId: callback.workId,
    result: { ...evidence, settlementId: uuidv7() },
  };
  for (let replay = 0; replay < 2; replay++) {
    const response = await fetch(endpoint('banking', callbackPath), {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + partner.TUITION_CALLBACK_TOKEN,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify(contradiction),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 409);
  }
  assert.equal(
    sql(
      bankDb,
      `SELECT count(*) FROM settlement_quarantine WHERE payment_id = '${id}'
    AND source = 'CALLBACK' AND reason = 'TERMINAL_MISMATCH'`,
    ),
    '1',
  );
  const report = operations('banking', 'status');
  assert.ok(
    report.quarantine.some((item) => item.paymentId === id && item.reason === 'TERMINAL_MISMATCH'),
  );
  await capture(payment);
});

test('Banking persists a partner Retry-After delay and keeps the hold covered', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  const inquiry = 'GET ' + exportPath + '/' + id;
  await fault(inquiry, 'overloaded');
  await authorize(payment);
  await eventually(
    () =>
      sql(
        bankDb,
        `SELECT count(*) FROM outbox WHERE payment_id = '${id}' AND operation = 'RESOLVE'
    AND attempts = 1 AND status = 'PENDING' AND next_attempt_at > clock_timestamp() + interval '2 seconds'`,
      ) === '1',
    'Expected a durable retry delay from the partner hint',
  );
  assert.equal(status(id), 'AWAITING_UNIVERSITY');
  assert.equal(
    sql(
      bankDb,
      `SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '${payment.accountId}'`,
    ),
    '1000000:800000',
  );
  await fault(inquiry, 'forward');
  await capture(payment);
});

test('SMTP retry exhaustion leaves payment posted and an audited receipt re-drive delivers it', async () => {
  const payment = await prepare();
  const id = payment.paymentId;
  try {
    compose('stop', 'mailpit');
    await authorize(payment);
    await capture(payment);
    await eventually(
      () => work(bankDb, 'outbox', id, 'RECEIPT')?.status === 'STALLED',
      'Expected exhausted SMTP retries',
      45_000,
    );
  } finally {
    restart('mailpit');
  }
  const receipt = work(bankDb, 'outbox', id, 'RECEIPT');
  assert.ok(operations('banking', 'status').stalled.some((item) => item.workId === receipt.workId));
  assert.deepEqual(
    operations('banking', 'redrive', receipt.workId, 'operations-suite', 'SMTP restored'),
    { workId: receipt.workId, rescheduled: true },
  );
  await eventually(() => work(bankDb, 'outbox', id, 'RECEIPT')?.status === 'DONE');
  assert.equal(
    sql(bankDb, `SELECT previous_attempts FROM work_redrives WHERE work_id = '${receipt.workId}'`),
    String(receipt.attempts),
  );
  assert.throws(
    () =>
      operations(
        'banking',
        'redrive',
        receipt.workId,
        'operations-suite',
        'Duplicate operator request',
      ),
    /Work is absent or no longer stalled/,
  );
  assert.equal(
    sql(bankDb, `SELECT count(*) FROM work_redrives WHERE work_id = '${receipt.workId}'`),
    '1',
  );
  const messages = (await payment.client.messages()).filter(
    (message) =>
      message.Subject === 'iBanking tuition payment receipt' && message.Snippet.includes(id),
  );
  assert.equal(messages.length, 1);
  assert.equal(work(bankDb, 'outbox', id, 'RECEIPT').workId, receipt.workId);
  await capture(payment);
});
