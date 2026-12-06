import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { test } from 'node:test';

const COMPOSE_FILE = 'compose.microservices.yaml';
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

async function fetchOtpFromMailpit(paymentId, recipientEmail) {
  return eventually(async () => {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
    if (!res.ok) return null;
    const json = await res.json();
    for (const msg of json.messages ?? []) {
      const isRecipient = msg.To?.some((t) => t.Address === recipientEmail);
      if (isRecipient) {
        const detailRes = await fetch(`${MAILPIT_BASE}/api/v1/message/${msg.ID}`);
        if (!detailRes.ok) continue;
        const detail = await detailRes.json();
        const bodyText = detail.Text || detail.HTML || '';
        const match =
          /verification code is ([0-9]{6})\b/.exec(bodyText) || bodyText.match(/\b\d{6}\b/);
        if (match) return match[1] || match[0];
      }
    }
    return null;
  }, `Fetch OTP for payment ${paymentId} to ${recipientEmail}`);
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
  console.log(`[E2E]    OTP Code retrieved: ${otpCode}`);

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
  'E2E Real-Time SSE Balance Pipeline: adjustment -> hold -> capture + Last-Event-ID reconnect recovery',
  { timeout: 90000 },
  async () => {
    const testId = 'sse_' + crypto.randomUUID().slice(0, 8);
    const customer = await createCustomerAccount(testId, 5_000_000);
    const { studentId, obligationId } = seedStudentAndObligation(testId, 800_000);
    const token = await loginCustomer(customer.username, customer.password);

    const sse = openSseRecorder(token);
    try {
      const ready = await sse.waitForEvent((e) => e.event === 'stream.ready', 'stream.ready');
      assert.equal(ready.data.mode, 'kafka');

      // 1. Admin balance adjustment reflects live via SSE without reload
      const adjRes = await fetch(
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
      assert.equal(adjRes.status, 200);

      const adjSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '10000000' &&
          e.data.availableBalanceVnd === '10000000',
        'SSE admin balance adjustment',
      );
      assert.equal(adjSse.data.reservedVnd, '0');
      const seqAfterAdjust = BigInt(adjSse.data.payerSeq);
      assert.ok(seqAfterAdjust >= 1n);

      // 2. Initiate + verify OTP, observing reserve hold via SSE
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

      const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
      const verifyRes = await fetch(
        `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify({ otp: otpCode }),
        },
      );
      assert.equal(verifyRes.status, 202);

      const holdSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '10000000' &&
          e.data.availableBalanceVnd === '9200000',
        'SSE reserve hold balance.updated',
      );
      assert.equal(holdSse.data.reservedVnd, '800000');
      assert.ok(BigInt(holdSse.data.payerSeq) > seqAfterAdjust);

      // 3. Capture completes -> postedBalance drops to 9200000 and reservedVnd returns to 0
      const captureSse = await sse.waitForEvent(
        (e) =>
          e.event === 'balance.updated' &&
          e.data.postedBalanceVnd === '9200000' &&
          e.data.availableBalanceVnd === '9200000',
        'SSE capture balance.updated',
      );
      assert.equal(captureSse.data.reservedVnd, '0');
      assert.ok(BigInt(captureSse.data.payerSeq) > BigInt(holdSse.data.payerSeq));

      const paymentReadySeq = await sse.waitForEvent(
        (e) => e.event === 'payment.updated' && e.data.status === 'SUCCEEDED',
        'SSE payment SUCCEEDED',
      );
      const cursorBeforeDisconnect = `${paymentReadySeq.data.payerSeq}:${captureSse.data.payerSeq}`;

      // 4. Close SSE, update balance while disconnected, reconnect with Last-Event-ID & recover missed balance update
      await sse.close();

      // Ensure Mongo projection finishes projecting up through captureSse before reconnecting
      await eventually(async () => {
        const snap = mongoQuery(
          'account_balance_snapshots',
          JSON.stringify({ _id: customer.customerId }),
        );
        return snap && snap.includes('9200000') ? snap : null;
      }, 'Mongo balance snapshot synced');

      const topupRes = await fetch(
        `${ADMIN_GATEWAY_BASE}/api/admin/v1/accounts/${customer.customerId}`,
        {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${ADMIN_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ postedBalanceVnd: '11500000' }),
        },
      );
      assert.equal(topupRes.status, 200);

      await eventually(async () => {
        const snap = mongoQuery(
          'account_balance_snapshots',
          JSON.stringify({ _id: customer.customerId }),
        );
        return snap && snap.includes('11500000') ? snap : null;
      }, 'Mongo balance snapshot synced after offline adjustment');

      const reconnectedSse = openSseRecorder(token, cursorBeforeDisconnect);
      try {
        const missedBalance = await reconnectedSse.waitForEvent(
          (e) => e.event === 'balance.updated' && e.data.postedBalanceVnd === '11500000',
          'SSE Last-Event-ID balance catchup',
        );
        assert.equal(missedBalance.data.availableBalanceVnd, '11500000');
        assert.equal(missedBalance.data.reservedVnd, '0');
      } finally {
        await reconnectedSse.close();
      }

      assert.equal(
        tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`),
        'PAID',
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

    // Hold FOR UPDATE row lock on the obligation BEFORE OTP verification:
    // - Payment revalidate (plain SELECT) still reads status='OPEN' and ReserveFunds executes cleanly.
    // - University POST /confirm blocks on SELECT ... FOR UPDATE until the SSE hold arrives.
    // - Test then commits status='PAID', causing University to return ALREADY_PAID and trigger compensation.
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
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    locker.stdin.write(
      `BEGIN;\nSELECT id FROM obligations WHERE id = '${obligationId}' FOR UPDATE;\n`,
    );
    await new Promise((r) => setTimeout(r, 400));

    const sse = openSseRecorder(token);
    try {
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
        expectedVersion: '1',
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
      await sse.close();
    }
  },
);
