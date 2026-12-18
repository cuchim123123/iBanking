import assert from 'node:assert/strict';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { assertFinancialState } from '../tests/support/assert-financial-state.mjs';
import {
  adminToken,
  bankingDb,
  compose,
  gateway,
  jsonRequest,
  mailpit,
  universityDb,
  universityWeb,
  verifyFixture,
  waitFor,
} from '../tests/support/release-compose.mjs';

const paymentBase = '/api/v1/payments';
const amountVnd = 500_000;
const initialBalance = 5_000_000;
const obligationVersion = '2026.1';
const cohortSize = 8;
const paymentPlan = [1, 4, 4, 1];
const readPlan = [1, 8, 8, 1, 1, 8];
const sampleSize = 256;
const syntheticPayer = 'b0cf013e-7ea4-4c37-87ad-c55b50fdb0cf';

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  assert.ok(sorted.length);
  const valueAt = (p) => Math.round(sorted[Math.ceil(sorted.length * p) - 1] * 1000) / 1000;
  return { p50: valueAt(0.5), p95: valueAt(0.95), p99: valueAt(0.99), max: valueAt(1) };
}

async function measure(size, concurrency, operation) {
  const latency = [];
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async (_, lane) => {
      for (let i = lane; i < size; i += concurrency) {
        const callStarted = performance.now();
        await operation(i);
        latency.push(performance.now() - callStarted);
      }
    }),
  );
  return {
    size,
    concurrency,
    perSecond: +((size * 1_000) / (performance.now() - started)).toFixed(2),
    latencyMs: percentiles(latency),
  };
}

async function paymentFixtures(count) {
  const nonce = randomBytes(4).toString('hex');
  const password = 'Fixture-' + randomBytes(16).toString('hex');
  const salt = randomBytes(16);
  const hash =
    'scrypt$' + salt.toString('hex') + '$' + scryptSync(password, salt, 64).toString('hex');
  const fixtures = Array.from({ length: count }, (_, i) => {
    const name = `p7_${nonce}_${i}`;
    return {
      payerId: randomUUID(),
      accountId: randomUUID(),
      obligationId: randomUUID(),
      studentId: name.toUpperCase(),
      username: name,
      email: name + '@example.test',
      amountVnd,
      initialBalance,
      obligationVersion,
    };
  });
  const students = fixtures
    .map(({ studentId }) => `('${studentId}', 'Release benchmark', 'Engineering', 'ACTIVE')`)
    .join(',');
  await Promise.all([
    bankingDb(
      'account_user',
      'account_db',
      `BEGIN;
      INSERT INTO customers (id, username, password_hash, full_name, phone, email) VALUES
      ${fixtures.map((x) => `('${x.payerId}', '${x.username}', '${hash}', 'Release benchmark', '0901234567', '${x.email}')`).join(',')};
      INSERT INTO accounts (id, customer_id, account_number, posted_balance_vnd) VALUES
      ${fixtures.map((x) => `('${x.accountId}', '${x.payerId}', '${x.username}', ${initialBalance})`).join(',')};
      COMMIT`,
    ),
    universityDb(
      'student',
      `INSERT INTO students (mssv, full_name, faculty, enrollment_status) VALUES ${students}`,
    ),
    universityDb(
      'tuition',
      `BEGIN;
      INSERT INTO student_snapshots (mssv, full_name, faculty, enrollment_status) VALUES ${students} ON CONFLICT DO NOTHING;
      INSERT INTO obligations (id, mssv, amount_vnd, version, status) VALUES
      ${fixtures.map((x) => `('${x.obligationId}', '${x.studentId}', ${amountVnd}, '${obligationVersion}', 'OPEN')`).join(',')};
      COMMIT`,
    ),
  ]);
  for (let i = 0; i < fixtures.length; i += 4) {
    await Promise.all(
      fixtures.slice(i, i + 4).map(async (f) => {
        const { accessToken } = await jsonRequest(gateway, '/api/v1/auth/login', {
          method: 'POST',
          body: { username: f.username, password },
        });
        assert.ok(accessToken);
        f.token = accessToken;
      }),
    );
  }
  return fixtures;
}

async function settle(f) {
  const { token, studentId, obligationId } = f;
  const lookup = await jsonRequest(gateway, `/api/v1/students/${studentId}/tuition`, { token });
  assert.equal(lookup.obligationId ?? lookup.invoiceId, obligationId);
  const pending = await jsonRequest(gateway, paymentBase, {
    token,
    key: randomUUID(),
    method: 'POST',
    expected: 201,
    body: { studentId, invoiceId: obligationId, acceptedTermsVersion: obligationVersion },
  });
  assert.equal(pending.status, 'PENDING_OTP');
  assert.ok(pending.recipientEmail === f.email);
  assert.ok(Number.isFinite(Date.parse(pending.expiresAt)));
  const { paymentId } = pending;
  f.paymentId = paymentId;
  const otp = await waitFor(async () => {
    const { messages } = await jsonRequest(mailpit, '/api/v1/messages?limit=100');
    const message = messages.find(
      (entry) =>
        entry.Subject === 'iBanking tuition payment verification' &&
        entry.To.some(({ Address }) => Address === f.email),
    );
    if (!message) return undefined;
    const detail = await jsonRequest(mailpit, '/api/v1/message/' + message.ID);
    return /verification code is ([0-9]{6})\b/.exec(detail.Text ?? detail.HTML)?.[1];
  }, 'fixture OTP');
  const verifyStarted = performance.now();
  await jsonRequest(gateway, `${paymentBase}/${paymentId}/otp/verify`, {
    token,
    method: 'POST',
    key: randomUUID(),
    body: { otp },
    expected: 202,
  });
  const terminal = await waitFor(async () => {
    const { status } = await jsonRequest(gateway, `${paymentBase}/${paymentId}`, { token });
    return ['SUCCEEDED', 'FAILED', 'EXPIRED'].includes(status) ? status : undefined;
  }, 'payment terminal outcome');
  assert.equal(terminal, 'SUCCEEDED');
  f.verifyToTerminalMs = performance.now() - verifyStarted;
  const { items } = await jsonRequest(gateway, paymentBase, { token });
  assert.ok(items.some((item) => item.paymentId === paymentId && item.status === 'SUCCEEDED'));
}

function ownerQueries() {
  return {
    queryBanking: bankingDb,
    queryUniversity: (sql) => universityDb('tuition', sql),
    bankId: process.env.PARTNER_BANK_ID ?? 'test-bank',
  };
}

function quotedIds(values) {
  return values
    .map((value) => {
      assert.match(value, /^[0-9a-f-]{36}$/i);
      return `'${value}'`;
    })
    .join(',');
}

async function holdObservation(ids, signal) {
  let samples = 0;
  let maxCount = 0;
  let maxOldestMs = 0;
  while (!signal.aborted) {
    const [active, oldest] = (
      await bankingDb(
        'account_user',
        'account_db',
        `
      SELECT count(*), coalesce(max(round(extract(epoch FROM clock_timestamp() - created_at) * 1000)), 0)
      FROM fund_reservations WHERE status = 'ACTIVE' AND account_id IN (${ids})`,
      )
    )
      .split('|')
      .map(Number);
    samples += 1;
    maxCount = Math.max(maxCount, active);
    maxOldestMs = Math.max(maxOldestMs, oldest);
    if (!signal.aborted) await delay(200);
  }
  return { samples, maxCount, maxOldestMs };
}

async function outcomeMetrics(fixtures) {
  const ids = quotedIds(fixtures.map((f) => f.paymentId));
  const captureEvents = (
    await bankingDb(
      'payment_user',
      'payment_db',
      `
    SELECT id, extract(epoch FROM occurred_at) * 1000
    FROM payment_outbox_events
    WHERE event_type = 'banking.payment.captured.v1' AND aggregate_id IN (${ids}) ORDER BY id
  `,
    )
  )
    .split('\n')
    .map((row) => row.split('|'));
  assert.equal(captureEvents.length, fixtures.length);
  const { MongoClient } = createRequire(import.meta.url)('mongodb');
  const mongo = await MongoClient.connect(
    'mongodb://127.0.0.1:27017/banking_read?directConnection=true',
    { serverSelectionTimeoutMS: 5_000 },
  );
  let projection;
  try {
    const collection = mongo.db('banking_read').collection('processed_events');
    const docs = await waitFor(async () => {
      const applied = await collection
        .find({ _id: { $in: captureEvents.map(([id]) => id) } })
        .toArray();
      return applied.length === captureEvents.length ? applied : undefined;
    }, 'matched capture events in MongoDB');
    const seen = new Map(docs.map((doc) => [doc._id, doc.processedAt.getTime()]));
    projection = percentiles(
      captureEvents.map(([id, occurred]) => seen.get(id) - Number(occurred)),
    );
  } finally {
    await mongo.close();
  }
  await waitFor(async () => {
    const accepted = await bankingDb(
      'notification_user',
      'notification_db',
      `
      SELECT count(*) FROM email_deliveries WHERE kind='RECEIPT_EMAIL'
        AND status='ACCEPTED_BY_SMTP' AND payment_id IN (${ids})`,
    );
    return Number(accepted) === fixtures.length ? true : undefined;
  }, 'receipt acknowledgment');
  const [active, sagaAttempts, tuitionAttempts, emailRetries] = await Promise.all([
    bankingDb(
      'account_user',
      'account_db',
      `SELECT count(*) FROM fund_reservations WHERE status='ACTIVE' AND id IN (${ids})`,
    ),
    bankingDb(
      'payment_user',
      'payment_db',
      `SELECT coalesce(sum(attempts),0) FROM payment_sagas WHERE id IN (${ids})`,
    ),
    universityDb(
      'tuition',
      `SELECT coalesce(sum(attempts),0) FROM work WHERE payment_id IN (${ids})`,
    ),
    bankingDb(
      'notification_user',
      'notification_db',
      `SELECT coalesce(sum(attempts-1),0) FROM email_deliveries WHERE payment_id IN (${ids})`,
    ),
  ]);
  assert.equal(active, '0');
  return {
    captureOutboxToProjectionMs: projection,
    activeHoldsAfter: +active,
    sagaAttemptCounter: +sagaAttempts,
    tuitionAttemptCounter: +tuitionAttempts,
    smtpRetries: +emailRetries,
  };
}

// Run the shipped DAO in the Payment image on a separate fixed eight-connection pool.
async function statusDaoSample(payerId) {
  const { createRequire: makeRequire } = await import('node:module');
  const require = makeRequire('/workspace/package.json');
  const { Pool } = require('pg');
  const {
    PostgresPaymentStatusDao,
  } = require('./dist/apps/payment-service/src/payment/infrastructure/persistence/postgres-payment-status.dao.js');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 8,
    statement_timeout: 5_000,
  });
  let acquisition = [];
  let peakWaiting = 0;
  const timed = {
    async query(...args) {
      const started = performance.now();
      const pending = pool.connect();
      peakWaiting = Math.max(peakWaiting, pool.waitingCount);
      const connection = await pending;
      acquisition.push(performance.now() - started);
      try {
        return await connection.query(...args);
      } finally {
        connection.release();
      }
    },
  };
  try {
    const { rows } = await pool.query('SELECT id FROM payments WHERE payer_id=$1 ORDER BY id', [
      payerId,
    ]);
    assert.equal(rows.length, 4096);
    const dao = new PostgresPaymentStatusDao(timed);
    await measure(64, 8, (i) => dao.findStatus(payerId, rows[i].id));
    const samples = [];
    for (const concurrency of readPlan) {
      acquisition = [];
      peakWaiting = 0;
      const sample = await measure(1024, concurrency, async (i) => {
        const { id } = rows[(i * 179) % rows.length];
        assert.equal((await dao.findStatus(payerId, id))?.paymentId, id);
      });
      samples.push({
        ...sample,
        checkoutMs: percentiles(acquisition),
        peakPoolWaiters: peakWaiting,
      });
    }
    return samples;
  } finally {
    await pool.end();
  }
}

async function daoBenchmark() {
  await bankingDb(
    'payment_user',
    'payment_db',
    `
    INSERT INTO payments (id,payer_id,account_id,obligation_id,obligation_version,amount_vnd,terms_version,recipient_email,status,completed_at)
    SELECT gen_random_uuid(),'${syntheticPayer}',gen_random_uuid(),gen_random_uuid(),'1',1,'1','perf@example.test','SUCCEEDED',clock_timestamp()
    FROM generate_series(1,4096) WHERE NOT EXISTS (SELECT 1 FROM payments WHERE payer_id='${syntheticPayer}');
    ANALYZE payments`,
  );
  const code = `const assert = require('node:assert/strict'); const readPlan = ${JSON.stringify(readPlan)};
    ${percentiles.toString()} ${measure.toString()} ${statusDaoSample.toString()}
    statusDaoSample(${JSON.stringify(syntheticPayer)}).then(x => process.stdout.write(JSON.stringify(x)))
      .catch(e => { console.error(e.name + ': ' + e.message); process.exitCode=1 });`;
  return JSON.parse(await compose('exec', '-T', 'payment-service', 'node', '-e', code));
}

async function readBenchmarks(fixture, enrichmentCounts) {
  const status = () =>
    jsonRequest(gateway, paymentBase + '/' + fixture.paymentId, { token: fixture.token }).then(
      (row) => assert.equal(row.status, 'SUCCEEDED'),
    );
  const history = async () => {
    const { items } = await jsonRequest(gateway, paymentBase, { token: fixture.token });
    assert.equal(items[0]?.paymentId, fixture.paymentId);
    if (enrichmentCounts) {
      const source = items[0].enrichmentSource ?? 'unspecified';
      enrichmentCounts[source] = (enrichmentCounts[source] ?? 0) + 1;
    }
  };
  const result = {};
  for (const [name, run] of Object.entries({ status, history })) {
    await measure(64, 8, run);
    result[name] = [];
    for (const width of readPlan) result[name].push(await measure(sampleSize, width, run));
  }
  return result;
}

async function studentBenchmark() {
  const prefix = 'P7S' + randomBytes(4).toString('hex').toUpperCase();
  await universityDb(
    'student',
    `INSERT INTO students (mssv, full_name, faculty, enrollment_status, updated_at)
    SELECT '${prefix}' || lpad(n::text,4,'0'), 'Release directory', 'Engineering', 'ACTIVE', statement_timestamp()
    FROM generate_series(1,400) AS n`,
  );
  const expected = Number(await universityDb('student', 'SELECT count(*) FROM students'));
  assert.ok(
    expected <= 500,
    'Run the matched sweep on a fresh project before adding the large regression cohort',
  );
  const reconcile = () =>
    jsonRequest(universityWeb, '/tuition-admin/student-snapshots/reconcile', {
      method: 'POST',
      token: adminToken,
    });
  const first = await reconcile();
  assert.equal(first.fetched, expected);
  const times = await measure(12, 1, async () => {
    const { fetched, applied, staleSkipped } = await reconcile();
    assert.deepEqual([fetched, applied, staleSkipped], [expected, 0, expected]);
  });
  return {
    rowsPerSweep: expected,
    firstApplied: first.applied,
    ...times,
    rowsPerSecond: +(expected * times.perSecond).toFixed(1),
  };
}

await verifyFixture();
const [action, path] = process.argv.slice(2);
if (action === '--check-golden') {
  const { canary } = JSON.parse(await readFile(path, 'utf8'));
  await assertFinancialState(ownerQueries(), canary, 'SUCCEEDED');
  console.log(
    JSON.stringify({
      upgradeCanary: canary.paymentId,
      authoritativeOwners: 4,
      status: 'SUCCEEDED',
    }),
  );
} else if (action === '--reads-only') {
  const [fixture] = await paymentFixtures(1);
  await settle(fixture);
  await outcomeMetrics([fixture]);
  const profiles = Number(await universityDb('student', 'SELECT count(*) FROM students'));
  const payments = Number(
    await bankingDb('payment_user', 'payment_db', 'SELECT count(*) FROM payments'),
  );
  const enrichmentCounts = {};
  const gatewayReads = await readBenchmarks(fixture, enrichmentCounts);
  console.log(JSON.stringify({ profiles, payments, enrichmentCounts, gatewayReads }, null, 2));
} else {
  assert.equal(
    action,
    undefined,
    'Expected no argument, --reads-only, or --check-golden with the reference benchmark result',
  );
  const fixtures = await paymentFixtures(1 + paymentPlan.length * cohortSize);
  await settle(fixtures[0]);
  const probe = new AbortController();
  const holds = holdObservation(quotedIds(fixtures.map((f) => f.accountId)), probe.signal);
  // Attach an error handler immediately while traffic is running.
  const observed = holds.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  const payments = [];
  try {
    for (const [index, width] of paymentPlan.entries()) {
      const selection = fixtures.slice(1 + index * cohortSize, 1 + (index + 1) * cohortSize);
      const result = await measure(cohortSize, width, (slot) => settle(selection[slot]));
      payments.push({
        ...result,
        verifyToTerminalMs: percentiles(selection.map((f) => f.verifyToTerminalMs)),
      });
    }
  } finally {
    probe.abort();
    await observed;
  }
  const holdResult = await observed;
  if (holdResult.error) throw holdResult.error;
  for (const fixture of [fixtures[0], fixtures.at(-1)]) {
    await assertFinancialState(ownerQueries(), fixture, 'SUCCEEDED');
  }
  const { payerId, accountId, obligationId, studentId, paymentId } = fixtures[0];
  const result = {
    canary: {
      payerId,
      accountId,
      obligationId,
      studentId,
      paymentId,
      amountVnd,
      initialBalance,
      obligationVersion,
    },
    payments,
    observedHolds: holdResult.value,
    outcomes: await outcomeMetrics(fixtures.slice(1)),
    gatewayReads: await readBenchmarks(fixtures[0]),
    daoReads: await daoBenchmark(),
    studentSweep: await studentBenchmark(),
  };
  console.log(JSON.stringify(result, null, 2));
}
