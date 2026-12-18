import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { assertFinancialState } from './support/assert-financial-state.mjs';

const COMPOSE_FILE = 'compose.microservices.yaml';
const WEB_BASE = 'http://127.0.0.1:3100';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
const ADMIN_GATEWAY_BASE = 'http://127.0.0.1:8081';
const MAILPIT_BASE = 'http://127.0.0.1:8025';
const ADMIN_TOKEN = process.env.ADMIN_API_TOKEN || 'dev_admin_api_token_for_local_compose_only';

function openSseRecorder(token, lastEventId = null) {
  const controller = new AbortController();
  const events = [];

  const readyPromise = (async () => {
    const headers = {
      accept: 'text/event-stream',
      authorization: `Bearer ${token}`,
    };
    if (lastEventId) {
      headers['Last-Event-ID'] = lastEventId;
    }
    const res = await fetch(`${GATEWAY_BASE}/api/v1/events/stream`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    assert.equal(res.status, 200, `SSE /api/v1/events/stream returned HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let frame = { id: null, event: 'message', dataLines: [] };

    const pushLine = (rawLine) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        if (frame.dataLines.length > 0) {
          events.push({
            id: frame.id,
            event: frame.event,
            data: JSON.parse(frame.dataLines.join('\n')),
          });
        }
        frame = { id: null, event: 'message', dataLines: [] };
        return;
      }
      if (line.startsWith(':')) return;
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      const rawVal = idx === -1 ? '' : line.slice(idx + 1);
      const val = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;
      if (field === 'id') frame.id = val;
      else if (field === 'event') frame.event = val;
      else if (field === 'data') frame.dataLines.push(val);
    };

    try {
      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let start = 0;
        for (let i = 0; i < buffer.length; i += 1) {
          if (buffer[i] === '\n') {
            pushLine(buffer.slice(start, i));
            start = i + 1;
          }
        }
        buffer = buffer.slice(start);
      }
    } catch {
      // Expected AbortError on close()
    }
  })();

  return {
    events,
    async waitForEvent(predicate, label = 'SSE event', timeoutMs = 25000) {
      return eventually(async () => events.find(predicate) ?? null, label, timeoutMs, 100);
    },
    async close() {
      controller.abort();
      await readyPromise.catch(() => undefined);
    },
  };
}

function composeExec(service, ...cmd) {
  return execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'exec', '-T', service, ...cmd], {
    encoding: 'utf8',
    timeout: 30000,
  }).trim();
}

function psql(dbUser, dbName, query) {
  return composeExec(
    'banking-db',
    'psql',
    '-U',
    dbUser,
    '-d',
    dbName,
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-c',
    query,
  );
}

function studentDb(query) {
  return composeExec(
    'student-db',
    'psql',
    '-U',
    'student_user',
    '-d',
    'student_db',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-c',
    query,
  );
}

function tuitionDb(query) {
  return composeExec(
    'tuition-db',
    'psql',
    '-U',
    'tuition_user',
    '-d',
    'tuition_db',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-c',
    query,
  );
}

function mongoQuery(collection, filterJson) {
  const code = `db.${collection}.find(${filterJson}).toArray()`;
  return mongoCommand(code);
}

function mongoCommand(code) {
  return composeExec(
    'banking-read-mongo',
    'mongosh',
    'mongodb://127.0.0.1:27017/banking_read?replicaSet=rs0',
    '--quiet',
    '--eval',
    code,
  );
}

async function eventually(fn, label = 'operation', timeoutMs = 30000, pollIntervalMs = 500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const result = await fn();
      if (result) return result;
    } catch {
      // transient poll error, retry until deadline
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function createCustomerAccount(testId, initialBalanceVnd = 5000000) {
  const customerId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const username = `e2e_${testId}`;
  const password = `Pass_${testId}!123`;
  const email = `payer_${testId}@example.com`;

  const salt = crypto.randomBytes(16);
  const hash =
    'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(password, salt, 64).toString('hex');

  psql(
    'account_user',
    'account_db',
    `
    INSERT INTO customers (id, username, password_hash, full_name, phone, email)
    VALUES ('${customerId}', '${username}', '${hash}', 'E2E Payer ${testId}', '0901234567', '${email}');
    INSERT INTO accounts (id, customer_id, account_number, role, currency, posted_balance_vnd, reserved_vnd)
    VALUES ('${accountId}', '${customerId}', 'VND-${testId}', 'PAYER', 'VND', ${initialBalanceVnd}, 0);
  `,
  );

  return { customerId, accountId, username, password, email };
}

async function loginCustomer(username, password) {
  const res = await fetch(`${GATEWAY_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Login failed: ${text}`);
  const data = JSON.parse(text);
  return data.accessToken;
}

function seedStudentAndObligation(testId, amountVnd = 500000) {
  const studentId = `STD_${testId.toUpperCase()}`;
  const obligationId = crypto.randomUUID();

  studentDb(`
    INSERT INTO students (mssv, full_name, faculty, enrollment_status)
    VALUES ('${studentId}', 'Student ${testId}', 'Computer Science', 'ACTIVE')
    ON CONFLICT (mssv) DO NOTHING;
  `);

  tuitionDb(`
    INSERT INTO student_snapshots (mssv, full_name, faculty, enrollment_status)
    VALUES ('${studentId}', 'Student ${testId}', 'Computer Science', 'ACTIVE')
    ON CONFLICT (mssv) DO NOTHING;
    INSERT INTO obligations (id, mssv, amount_vnd, version, status)
    VALUES ('${obligationId}', '${studentId}', ${amountVnd}, '2026.1', 'OPEN')
    ON CONFLICT (id) DO NOTHING;
  `);

  return { studentId, obligationId };
}

async function fetchOtpFromMailpit(paymentId, recipientEmail, existingMessageIds = new Set()) {
  return eventually(async () => {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
    if (!res.ok) return null;
    const json = await res.json();
    for (const msg of json.messages ?? []) {
      const isRecipient = msg.To?.some((t) => t.Address === recipientEmail);
      if (
        isRecipient &&
        msg.Subject === 'iBanking tuition payment verification' &&
        !existingMessageIds.has(msg.ID)
      ) {
        const detailRes = await fetch(`${MAILPIT_BASE}/api/v1/message/${msg.ID}`);
        if (!detailRes.ok) continue;
        const detail = await detailRes.json();
        const bodyText = detail.Text || detail.HTML || '';
        const match = /verification code is ([0-9]{6})\b/.exec(bodyText);
        if (match) return match[1];
      }
    }
    return null;
  }, `Fetch OTP for payment ${paymentId} to ${recipientEmail}`);
}

async function verifyNewTuitionPayment(token, email, { studentId, obligationId }) {
  // Mailpit OTP messages have no payment identifier. Exclude the messages
  // already present before starting this payer's next payment.
  const mailbox = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
  assert.equal(mailbox.status, 200);
  const existingMessageIds = new Set(((await mailbox.json()).messages ?? []).map((msg) => msg.ID));
  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId,
      invoiceId: obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  assert.equal(initRes.status, 201);
  const { paymentId } = await initRes.json();
  const otp = await fetchOtpFromMailpit(paymentId, email, existingMessageIds);
  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp }),
  });
  assert.equal(verifyRes.status, 202);
  return paymentId;
}

// =============================================================================
// Full E2E Application Test
// =============================================================================
test('Full E2E App Flow: Gateway -> Auth -> Tuition Lookup -> Payment Initiation -> Mailpit OTP -> Saga Orchestration -> Invariants & Ledger & Projection', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const tuitionAmountVnd = 600000;
  const initialBalanceVnd = 5000000;

  console.log(`[E2E] 1. Creating customer account (initial balance: ${initialBalanceVnd} VND)...`);
  const customer = await createCustomerAccount(testId, initialBalanceVnd);

  console.log(`[E2E] 2. Logging in customer via Gateway (${GATEWAY_BASE}/api/v1/auth/login)...`);
  const token = await loginCustomer(customer.username, customer.password);
  assert.ok(token, 'JWT access token must be returned upon successful login');

  console.log(`[E2E] 3. Seeding student and tuition debt (${tuitionAmountVnd} VND)...`);
  const { studentId, obligationId } = seedStudentAndObligation(testId, tuitionAmountVnd);

  console.log(
    `[E2E] 4. Looking up tuition obligation via Gateway (/api/v1/students/${studentId}/tuition)...`,
  );
  const lookupRes = await fetch(`${GATEWAY_BASE}/api/v1/students/${studentId}/tuition`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(lookupRes.status, 200, 'Tuition lookup must return 200 OK');
  const lookupData = await lookupRes.json();
  assert.equal(lookupData.status, 'OPEN', 'Obligation status must be OPEN');
  assert.equal(String(lookupData.amountVnd), String(tuitionAmountVnd));

  console.log('[E2E] 5. Initiating tuition payment via Gateway (/api/v1/payments)...');
  const idempotencyKey = crypto.randomUUID();
  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': idempotencyKey,
    },
    body: JSON.stringify({
      studentId,
      invoiceId: obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  assert.equal(initRes.status, 201, 'Payment initiation must return 201 Created');
  const payment = await initRes.json();
  assert.equal(payment.status, 'PENDING_OTP', 'Payment status must be PENDING_OTP');
  assert.ok(payment.paymentId, 'Payment ID must be returned');

  console.log('[E2E] 6. Retrieving asynchronous OTP verification code from Mailpit...');
  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
  assert.match(otpCode, /^\d{6}$/, 'OTP code must be a 6-digit numeric string');

  console.log(
    `[E2E] 7. Verifying legacy /verify-otp is gone and submitting via /otp/verify (/api/v1/payments/${payment.paymentId}/otp/verify)...`,
  );
  const oldEndpointRes = await fetch(
    `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/verify-otp`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: otpCode }),
    },
  );
  assert.equal(oldEndpointRes.status, 404, 'Legacy /verify-otp endpoint must return 404 Not Found');

  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp: otpCode }),
  });
  assert.equal(verifyRes.status, 202, 'OTP verification must return 202 Accepted');
  const verifyData = await verifyRes.json();
  assert.equal(verifyData.status, 'PROCESSING');

  console.log(
    '[E2E] 8. Awaiting asynchronous Kafka Saga completion (Account Reserve -> University Settle -> Account Capture -> Ledger Post)...',
  );
  const finalStatus = await eventually(
    async () => {
      const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!sRes.ok) return null;
      const body = await sRes.json();
      return body.status === 'SUCCEEDED' ? body : null;
    },
    `Payment ${payment.paymentId} to reach SUCCEEDED`,
    35000,
    500,
  );
  assert.equal(
    finalStatus.status,
    'SUCCEEDED',
    'Payment must transition to terminal SUCCEEDED status',
  );
  console.log('[E2E]    Saga completed successfully with status: SUCCEEDED');

  console.log(
    '[E2E] 9. Verifying authoritative financial and domain invariants across microservices...',
  );
  // Invariant INV-001: Payer account balance deducted by exactly tuition amount, 0 remaining reserved
  const expectedPostedBalance = BigInt(initialBalanceVnd - tuitionAmountVnd);
  const accBal = psql(
    'account_user',
    'account_db',
    `SELECT posted_balance_vnd, reserved_vnd FROM accounts WHERE customer_id = '${customer.customerId}';`,
  );
  const [actualPostedVnd, actualReservedVnd] = accBal.split('|').map((s) => BigInt(s));
  assert.equal(
    actualPostedVnd,
    expectedPostedBalance,
    `INV-001: Posted balance must be ${expectedPostedBalance} VND`,
  );
  assert.equal(actualReservedVnd, 0n, 'INV-001: Reserved balance must return to 0 VND');

  // Fund reservation in account_db must be in terminal status CAPTURED
  const resStatus = psql(
    'account_user',
    'account_db',
    `SELECT status FROM fund_reservations WHERE id = '${payment.paymentId}';`,
  );
  assert.equal(resStatus, 'CAPTURED', 'Account fund reservation must be CAPTURED');

  // Invariant INV-002: Obligation in tuition_db must be PAID
  const oblStatus = tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`);
  assert.equal(oblStatus, 'PAID', 'INV-002: Tuition obligation status must be PAID');

  // Invariant INV-003: Double-entry balanced journal in ledger_db
  const journalCount = psql(
    'ledger_user',
    'ledger_db',
    `SELECT count(*) FROM journals j JOIN journal_entries e ON j.id = e.journal_id WHERE j.payment_id = '${payment.paymentId}';`,
  );
  assert.equal(
    journalCount,
    '2',
    'INV-003: Double-entry journal must have exactly 2 balanced lines',
  );

  // Verified in payment_db: payment status SUCCEEDED
  const payDbStatus = psql(
    'payment_user',
    'payment_db',
    `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
  );
  assert.equal(payDbStatus, 'SUCCEEDED', 'Payment row in payment_db must be SUCCEEDED');

  console.log('[E2E] 10. Verifying eventual consistency of MongoDB CQRS read projection...');
  const mongoRaw = await eventually(async () => {
    const out = mongoQuery(
      'payment_history_cases',
      JSON.stringify({ paymentId: payment.paymentId }),
    );
    return out && out.includes(payment.paymentId) ? out : null;
  }, 'MongoDB projection to capture payment case');
  assert.match(mongoRaw, /SUCCEEDED/, 'MongoDB CQRS read projection must show payment SUCCEEDED');

  console.log('[E2E] 11. Verifying customer receipt delivery in Mailpit...');
  const receiptFound = await eventually(
    async () => {
      const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
      if (!res.ok) return false;
      const json = await res.json();
      return json.messages?.some(
        (m) =>
          m.To?.some((t) => t.Address === customer.email) &&
          (m.Subject?.includes('receipt') || m.Snippet?.includes(payment.paymentId)),
      );
    },
    'Receipt email in Mailpit',
    15000,
  );
  assert.ok(receiptFound, 'Receipt email must be delivered to customer email address');

  console.log(
    '[E2E] Full E2E Application Test PASSED successfully! All invariants and workflows verified.',
  );
});

test(
  'Payment reads stay complete when Mongo has stale or missing payment cases',
  {
    skip: process.env.E2E_PROJECTION_FAULTS !== '1',
  },
  async () => {
    assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^ibanking-pass[0-9]+-[a-z0-9-]+$/);
    const testId = 'read_' + crypto.randomUUID().slice(0, 8);
    const customer = await createCustomerAccount(testId);
    const otherPayer = await createCustomerAccount(testId + '_other');
    const tuition = seedStudentAndObligation(testId);
    const token = await loginCustomer(customer.username, customer.password);
    const otherToken = await loginCustomer(otherPayer.username, otherPayer.password);
    const paymentId = await verifyNewTuitionPayment(token, customer.email, tuition);
    const historyUrl = new URL('/api/v1/payments', GATEWAY_BASE);
    historyUrl.searchParams.set('mssv', tuition.studentId);
    historyUrl.searchParams.set('q', 'Student ' + testId);
    const statusUrl = new URL('/api/v1/payments/' + paymentId, GATEWAY_BASE);
    const auth = { headers: { authorization: 'Bearer ' + token } };
    const finance = {
      paymentId,
      payerId: customer.customerId,
      accountId: customer.accountId,
      ...tuition,
      initialBalance: 5_000_000n,
      amountVnd: 500_000n,
    };
    const dbReaders = { queryBanking: psql, queryUniversity: tuitionDb, bankId: 'test-bank' };
    await eventually(async () => {
      const page = await fetch(historyUrl, auth);
      return (
        page.ok &&
        (await page.json()).items.some(
          (item) => item.paymentId === paymentId && item.enrichmentSource === 'CONSOLIDATED_MONGO',
        )
      );
    }, 'covered history from Mongo');

    const paymentKey = JSON.stringify({ _id: paymentId, payerId: customer.customerId });
    const saved = mongoCommand(`EJSON.stringify(db.payment_history_cases.findOne(${paymentKey}))`);
    assert.match(saved, new RegExp(paymentId));
    const watermarkKey = JSON.stringify({ _id: customer.customerId });
    const savedWatermark = mongoCommand(
      `EJSON.stringify(db.payer_projection_watermarks.findOne(${watermarkKey}))`,
    );
    const profileUrl = new URL(historyUrl);
    profileUrl.searchParams.set('searchScope', 'profile');
    profileUrl.searchParams.set('q', 'Computer Science');
    try {
      mongoCommand(
        `db.payment_history_cases.updateOne(${paymentKey}, { $set: { 'student.faculty': 'Computer Science' } })`,
      );
      const profile = await fetch(profileUrl, auth);
      assert.equal(profile.status, 200);
      assert.deepEqual(
        (await profile.json()).items.map((item) => item.paymentId),
        [paymentId],
      );
      mongoCommand(
        `db.payment_history_cases.updateOne(${paymentKey}, { $set: { status: 'PROCESSING' } })`,
      );
      for (const state of ['stale', 'missing']) {
        if (state === 'missing') {
          const deleted = mongoCommand(
            `db.payment_history_cases.deleteOne(${paymentKey}).deletedCount`,
          );
          assert.equal(deleted, '1');
        }
        const [status, page] = await Promise.all([fetch(statusUrl, auth), fetch(historyUrl, auth)]);
        assert.equal(status.status, 200, state);
        assert.equal(page.status, 200, state);
        const body = await status.json();
        assert.equal(body.status, 'SUCCEEDED', state);
        assert.equal(body.invoiceId, tuition.obligationId, state);
        const history = await page.json();
        assert.deepEqual(
          history.items.map((item) => [
            item.paymentId,
            item.amountVnd,
            item.status,
            item.enrichmentSource,
            item.studentName,
          ]),
          [[paymentId, '500000', 'SUCCEEDED', 'WRITE_DB_FALLBACK', 'Student ' + testId]],
          state,
        );
        await assertFinancialState(dbReaders, finance, 'SUCCEEDED');
      }
      const otherAuth = { headers: { authorization: 'Bearer ' + otherToken } };
      const forbidden = await fetch(statusUrl, otherAuth);
      assert.equal(forbidden.status, 404);
      const otherHistory = await fetch(historyUrl, otherAuth);
      assert.equal(otherHistory.status, 200);
      assert.deepEqual((await otherHistory.json()).items, []);
      mongoCommand(`db.payer_projection_watermarks.deleteOne(${watermarkKey})`);
      const unavailableProfile = await fetch(profileUrl, auth);
      assert.equal(unavailableProfile.status, 503);
      assert.equal((await unavailableProfile.json()).error.code, 'PROFILE_SEARCH_UNAVAILABLE');
      const availableHistory = await fetch(historyUrl, auth);
      assert.equal(availableHistory.status, 200);
      assert.equal((await availableHistory.json()).items[0]?.paymentId, paymentId);
    } finally {
      mongoCommand(
        `db.payment_history_cases.replaceOne(${paymentKey}, EJSON.parse(${JSON.stringify(saved)}), { upsert: true })`,
      );
      mongoCommand(
        `db.payer_projection_watermarks.replaceOne(${watermarkKey}, EJSON.parse(${JSON.stringify(savedWatermark)}), { upsert: true })`,
      );
    }
  },
);

test(
  'E2E SSE balance follows hold and capture, then catches up after another settled payment',
  { timeout: 90000 },
  async () => {
    const testId = 'sse_' + crypto.randomUUID().slice(0, 8);
    const customer = await createCustomerAccount(testId, 5_000_000);
    const tuition = seedStudentAndObligation(testId, 800_000);
    const token = await loginCustomer(customer.username, customer.password);

    const sse = openSseRecorder(token);
    try {
      const ready = await sse.waitForEvent((e) => e.event === 'stream.ready', 'stream.ready');
      assert.equal(ready.data.mode, 'kafka');

      // Ordinary admin credentials do not authorize direct financial edits.
      const editRes = await fetch(
        `${ADMIN_GATEWAY_BASE}/api/admin/v1/accounts/${customer.customerId}`,
        {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${ADMIN_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ postedBalanceVnd: '10000000' }),
        },
      );
      assert.equal(editRes.status, 403);
      assert.equal((await editRes.json()).error.code, 'FIXTURE_ONLY');

      const paymentId = await verifyNewTuitionPayment(token, customer.email, tuition);

      const holdSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '5000000' &&
          e.data.availableBalanceVnd === '4200000',
        'SSE reserve hold balance.updated',
      );
      assert.equal(holdSse.data.reservedVnd, '800000');
      assert.ok(BigInt(holdSse.data.payerSeq) >= 1n);

      // Capture posts the debit and clears the reserve.
      const captureSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '4200000' &&
          e.data.availableBalanceVnd === '4200000',
        'SSE capture balance.updated',
      );
      assert.equal(captureSse.data.reservedVnd, '0');
      assert.ok(BigInt(captureSse.data.payerSeq) > BigInt(holdSse.data.payerSeq));

      const paymentReadySeq = await sse.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === paymentId &&
          e.data.status === 'SUCCEEDED',
        'SSE payment SUCCEEDED',
      );
      const cursorBeforeDisconnect = `${paymentReadySeq.data.payerSeq}:${captureSse.data.payerSeq}`;

      // Settle a separate obligation while disconnected, then replay from the first capture.
      await sse.close();

      const nextTuition = seedStudentAndObligation(`${testId}_2`, 500_000);
      const nextPaymentId = await verifyNewTuitionPayment(token, customer.email, nextTuition);
      await eventually(
        () =>
          psql(
            'payment_user',
            'payment_db',
            `SELECT status FROM payments WHERE id = '${nextPaymentId}';`,
          ) === 'SUCCEEDED',
        'payment settled while the SSE client was disconnected',
      );

      await eventually(() => {
        const snap = mongoQuery(
          'account_balance_snapshots',
          JSON.stringify({
            _id: customer.customerId,
            postedBalanceVnd: '3700000',
            reservedVnd: '0',
          }),
        );
        return snap && snap !== '[]';
      }, 'Mongo balance snapshot synced after offline capture');

      const reconnectedSse = openSseRecorder(token, cursorBeforeDisconnect);
      try {
        const missedBalance = await reconnectedSse.waitForEvent(
          (e) => e.event === 'balance.updated' && e.data.postedBalanceVnd === '3700000',
          'SSE Last-Event-ID balance catchup',
        );
        assert.equal(missedBalance.data.availableBalanceVnd, '3700000');
        assert.equal(missedBalance.data.reservedVnd, '0');
        assert.ok(BigInt(missedBalance.data.payerSeq) > BigInt(captureSse.data.payerSeq));
      } finally {
        await reconnectedSse.close();
      }

      assert.equal(
        tuitionDb(
          `SELECT count(*) FROM obligations WHERE status = 'PAID'
           AND id IN ('${tuition.obligationId}', '${nextTuition.obligationId}');`,
        ),
        '2',
      );
    } finally {
      await sse.close();
    }
  },
);

test(
  'E2E Saga Compensation on ALREADY_PAID rejection: SSE hold -> release balance + FAILED releasedHold',
  { timeout: 90000 },
  async () => {
    const testId = 'comp_' + crypto.randomUUID().slice(0, 8);
    const payer = await createCustomerAccount(testId, 5_000_000);
    const { studentId, obligationId } = seedStudentAndObligation(testId, 1_200_000);
    const token = await loginCustomer(payer.username, payer.password);

    // Keep the obligation open for the Banking read while holding the lock
    // University needs to settle it. Commit the competing settlement after
    // observing the Banking hold, so University rejects the pending payment.
    const locker = spawn(
      'docker',
      [
        'compose',
        '-f',
        COMPOSE_FILE,
        'exec',
        '-T',
        'tuition-db',
        'psql',
        '-U',
        'tuition_user',
        '-d',
        'tuition_db',
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const lockerExit = once(locker, 'close');
    // The test awaits this promise after committing the competing settlement.
    void lockerExit.catch(() => {});
    let lockerOutput = '';
    locker.stdout.setEncoding('utf8').on('data', (chunk) => {
      lockerOutput += chunk;
    });
    let sse;
    try {
      locker.stdin.write(
        `BEGIN;\nSELECT id FROM obligations WHERE id = '${obligationId}' FOR UPDATE;\n\\echo LOCK_READY\n`,
      );
      await eventually(
        () => lockerOutput.includes('LOCK_READY'),
        'competing transaction acquired the obligation lock',
        15_000,
        100,
      );
      sse = openSseRecorder(token);
      await sse.waitForEvent((e) => e.event === 'stream.ready', 'Payer SSE ready');

      const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          studentId,
          invoiceId: obligationId,
          acceptedTermsVersion: '2026.1',
        }),
      });
      assert.equal(initRes.status, 201);
      const payment = await initRes.json();

      const otp = await fetchOtpFromMailpit(payment.paymentId, payer.email);
      const verifyRes = await fetch(
        `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify({ otp }),
        },
      );
      assert.equal(verifyRes.status, 202);

      // 1. Live hold applied via SSE before University confirmation returns
      const holdSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '5000000' &&
          e.data.availableBalanceVnd === '3800000',
        'Payer live reserve hold balance.updated',
      );
      assert.equal(holdSse.data.reservedVnd, '1200000');

      // Seed the competing accepted operation and its settlement in the fixture transaction.
      const settledPaymentId = crypto.randomUUID();
      const settlementId = crypto.randomUUID();
      const recordedAt = new Date();
      const acceptUntil = new Date(recordedAt.getTime() + 60_000).toISOString();
      const envelope = {
        obligationId,
        amountVnd: '1200000',
        currency: 'VND',
        expectedVersion: '2026.1',
        acceptUntil,
      };
      const fingerprint = crypto
        .createHash('sha256')
        .update(JSON.stringify(envelope))
        .digest('hex');
      const evidence = {
        bankId: 'fixture-bank',
        paymentId: settledPaymentId,
        settlementId,
        requestFingerprint: fingerprint,
        outcome: 'ACCEPTED',
        recordedAt: recordedAt.toISOString(),
      };
      locker.stdin.write(
        `INSERT INTO confirmation_operations (bank_id,payment_id,fingerprint,accept_until,request_envelope,outcome,result)
           VALUES ('fixture-bank','${settledPaymentId}','${fingerprint}','${acceptUntil}',
             '${JSON.stringify(envelope)}','ACCEPTED','${JSON.stringify(evidence)}');
         INSERT INTO settlements (id,obligation_id,bank_id,payment_id,accepted_at)
           VALUES ('${settlementId}','${obligationId}','fixture-bank','${settledPaymentId}','${evidence.recordedAt}');
         UPDATE obligations SET status = 'PAID' WHERE id = '${obligationId}';
         COMMIT;
         \\q
`,
      );
      locker.stdin.end();
      const [lockerCode] = await lockerExit;
      assert.equal(lockerCode, 0, 'Competing University settlement must commit');

      // 2. Compensation releases held funds live via SSE & emits FAILED ALREADY_PAID + releasedHold: true
      const releaseSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '5000000' &&
          e.data.availableBalanceVnd === '5000000' &&
          BigInt(e.data.payerSeq) > BigInt(holdSse.data.payerSeq),
        'Payer live compensation release balance.updated',
      );
      assert.equal(releaseSse.data.reservedVnd, '0');

      const failedSse = await sse.waitForEvent(
        (e) =>
          e.event === 'payment.updated' &&
          e.data.paymentId === payment.paymentId &&
          e.data.status === 'FAILED',
        'Payer payment.updated FAILED ALREADY_PAID',
      );
      assert.equal(failedSse.data.failureCode, 'ALREADY_PAID');
      assert.equal(failedSse.data.releasedHold, true);

      // Verify authoritative DB state after compensation
      assert.equal(
        psql(
          'account_user',
          'account_db',
          `SELECT status FROM fund_reservations WHERE id = '${payment.paymentId}';`,
        ),
        'RELEASED',
      );
      assert.equal(
        psql(
          'account_user',
          'account_db',
          `SELECT posted_balance_vnd || '|' || reserved_vnd FROM accounts WHERE customer_id = '${payer.customerId}';`,
        ),
        '5000000|0',
      );
      assert.equal(
        psql(
          'payment_user',
          'payment_db',
          `SELECT status || '|' || COALESCE(active_command_id::text, '') FROM payment_sagas WHERE id = '${payment.paymentId}';`,
        ),
        'FAILED|',
      );
    } finally {
      try {
        locker.stdin.end();
        locker.kill();
      } catch {
        // ignore
      }
      await sse?.close();
    }
  },
);

test('Chromium: sign in, pay tuition with emailed OTP, and view the posted transaction', async () => {
  const { chromium } = createRequire(import.meta.url)('playwright-core');
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.E2E_CHROMIUM_CHANNEL ?? 'chrome',
  });
  try {
    const testId = 'web_' + crypto.randomUUID().slice(0, 8);
    const customer = await createCustomerAccount(testId);
    const { studentId, obligationId } = seedStudentAndObligation(testId);
    const page = await browser.newPage();
    const response = await page.goto(WEB_BASE);
    assert.equal(response?.status(), 200);

    await page.getByLabel('Username', { exact: true }).fill(customer.username);
    await page.getByLabel('Password', { exact: true }).fill(customer.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const account = page.getByRole('region', { name: 'Account', exact: true });
    await account.getByText(/5[.]000[.]000/).waitFor();

    await page.getByLabel(/Student ID/i).fill(studentId);
    await page.getByRole('button', { name: 'Look up tuition' }).click();
    const tuition = page.getByRole('region', { name: 'Tuition result' });
    await tuition.getByText('Tuition Status: Unpaid', { exact: true }).waitFor();
    await tuition.getByText(obligationId, { exact: true }).waitFor();

    await tuition.getByRole('checkbox').check();
    const [created] = await Promise.all([
      page.waitForResponse(
        (result) =>
          new URL(result.url()).pathname === '/api/v1/payments' &&
          result.request().method() === 'POST',
      ),
      tuition.getByRole('button', { name: 'Proceed' }).click(),
    ]);
    assert.equal(created.status(), 201);
    const { paymentId } = await created.json();

    const otp = await fetchOtpFromMailpit(paymentId, customer.email);
    await tuition.getByLabel('Verification code', { exact: true }).fill(otp);
    const [verified] = await Promise.all([
      page.waitForResponse(
        (result) =>
          new URL(result.url()).pathname === '/api/v1/payments/' + paymentId + '/otp/verify' &&
          result.request().method() === 'POST',
      ),
      tuition.getByRole('button', { name: 'Verify code' }).click(),
    ]);
    assert.equal(verified.status(), 202);

    await tuition.getByText('Tuition Status: Paid', { exact: true }).waitFor();
    await tuition.getByText('Payment Status: Succeeded', { exact: true }).waitFor();
    await account.getByText(/4[.]500[.]000/).waitFor();
    const history = page.getByRole('region', { name: 'Transaction history' });
    await history.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByRole('button', { name: 'View transaction history' }).click();
    const transaction = history.getByRole('listitem').filter({ hasText: paymentId });
    await transaction.getByText(paymentId, { exact: true }).waitFor();
    await transaction.getByText('Settled', { exact: true }).waitFor();
    await transaction.getByText(/-500[.]000/).waitFor();

    await assertFinancialState(
      { queryBanking: psql, queryUniversity: tuitionDb, bankId: 'test-bank' },
      {
        paymentId,
        payerId: customer.customerId,
        accountId: customer.accountId,
        studentId,
        obligationId,
        initialBalance: 5_000_000n,
        amountVnd: 500_000n,
      },
      'SUCCEEDED',
    );
  } finally {
    await browser.close();
  }
});
