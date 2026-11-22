import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const COMPOSE_FILE = 'compose.microservices.yaml';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
const ADMIN_GATEWAY_BASE = 'http://127.0.0.1:8081';
const MAILPIT_BASE = 'http://127.0.0.1:8025';
const PAYMENT_DIRECT_BASE = 'http://127.0.0.1:3101';
const TUITION_DIRECT_BASE = 'http://127.0.0.1:3102';
const ADMIN_TOKEN = 'dev_admin_api_token_for_local_compose_only';
const CALLBACK_TOKEN = 'dev_tuition_callback_token_for_local_only';
const PARTNER_BANK_ID = 'test-bank';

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

async function eventually(fn, label, timeoutMs = 45000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for: ${label}${lastErr ? ` (${lastErr.message})` : ''}`,
  );
}

function extractPaymentId(urlPath) {
  const match = /\/tuition-confirmations\/([0-9a-f-]{36})/i.exec(urlPath);
  return match ? match[1].toLowerCase() : null;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function forwardHttp(targetBaseUrl, method, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlPath, targetBaseUrl);
    const outHeaders = { ...headers };
    delete outHeaders.host;
    delete outHeaders.connection;
    if (body.length > 0) {
      outHeaders['content-length'] = String(body.length);
    }

    const upstreamReq = http.request(target, { method, headers: outHeaders }, (upstreamRes) => {
      const resChunks = [];
      upstreamRes.on('data', (c) => resChunks.push(c));
      upstreamRes.on('end', () => {
        resolve({
          statusCode: upstreamRes.statusCode ?? 502,
          headers: upstreamRes.headers,
          body: Buffer.concat(resChunks),
        });
      });
    });
    upstreamReq.on('error', reject);
    if (body.length > 0) {
      upstreamReq.write(body);
    }
    upstreamReq.end();
  });
}

function createUniversityFaultProxy() {
  const state = {
    outage: false,
    blockedRequests: 0,
    putHits: 0,
    getHits: 0,
    closureHits: 0,
    dropPutAfterAcceptCommit: new Set(),
    dropInquiryResponsesRemaining: new Map(),
    droppedPutPayments: new Set(),
    droppedInquiryPayments: new Set(),
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    const method = req.method ?? 'GET';
    const isConfirmationPath = urlPath.includes('/tuition-confirmations');
    const paymentId = extractPaymentId(urlPath);

    if (method === 'PUT' && urlPath.endsWith('/closure')) state.closureHits += 1;
    else if (method === 'PUT' && isConfirmationPath) state.putHits += 1;
    else if (method === 'GET' && isConfirmationPath) state.getHits += 1;

    if (state.outage && isConfirmationPath) {
      state.blockedRequests += 1;
      req.socket.destroy();
      return;
    }

    const body = await readRequestBody(req);

    try {
      const upstream = await forwardHttp(TUITION_DIRECT_BASE, method, urlPath, req.headers, body);

      // Scenario 1 fault: forward PUT to University so it admits + commits ACCEPTED,
      // wait for confirmation_operations to reach ACCEPTED in tuition_db, then drop TCP socket.
      if (
        paymentId &&
        method === 'PUT' &&
        !urlPath.endsWith('/closure') &&
        state.dropPutAfterAcceptCommit.has(paymentId) &&
        (upstream.statusCode === 202 || upstream.statusCode === 200)
      ) {
        state.dropPutAfterAcceptCommit.delete(paymentId);
        await eventually(
          () => {
            const status = tuitionDb(
              `SELECT outcome FROM confirmation_operations WHERE payment_id = '${paymentId}';`,
            );
            return status === 'ACCEPTED';
          },
          `University commit ACCEPTED for ${paymentId} before dropping HTTP response`,
          8000,
          100,
        );
        state.droppedPutPayments.add(paymentId);
        req.socket.destroy();
        return;
      }

      // Scenario 1 additional fault: drop GET inquiry response after University already returns 200 ACCEPTED
      if (paymentId && method === 'GET' && isConfirmationPath && upstream.statusCode === 200) {
        const remaining = state.dropInquiryResponsesRemaining.get(paymentId) ?? 0;
        if (remaining > 0) {
          state.dropInquiryResponsesRemaining.set(paymentId, remaining - 1);
          state.droppedInquiryPayments.add(paymentId);
          req.socket.destroy();
          return;
        }
      }

      res.writeHead(upstream.statusCode, upstream.headers);
      res.end(upstream.body);
    } catch {
      req.socket.destroy();
    }
  });

  return { server, state };
}

function createCallbackFaultProxy() {
  const state = {
    dropCallbacksFor: new Set(),
    capturedCallbacks: new Map(),
    droppedCallbackAttempts: 0,
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    const method = req.method ?? 'POST';
    const body = await readRequestBody(req);

    let parsedBody;
    try {
      parsedBody = JSON.parse(body.toString('utf8'));
    } catch {
      parsedBody = null;
    }

    const callbackPaymentId = parsedBody?.result?.paymentId?.toLowerCase?.() ?? null;
    if (callbackPaymentId && state.dropCallbacksFor.has(callbackPaymentId)) {
      state.droppedCallbackAttempts += 1;
      if (!state.capturedCallbacks.has(callbackPaymentId)) {
        state.capturedCallbacks.set(callbackPaymentId, {
          headers: { ...req.headers },
          rawBody: body.toString('utf8'),
          parsedBody,
        });
      }
      req.socket.destroy();
      return;
    }

    try {
      const upstream = await forwardHttp(PAYMENT_DIRECT_BASE, method, urlPath, req.headers, body);
      res.writeHead(upstream.statusCode, upstream.headers);
      res.end(upstream.body);
    } catch {
      req.socket.destroy();
    }
  });

  return { server, state };
}

async function createCustomer(initialBalanceVnd) {
  const suffix = crypto.randomBytes(4).toString('hex');
  const username = `fault_${suffix}`;
  const email = `${username}@ibanking.local`;
  const password = `Pass_${suffix}!`;
  const res = await fetch(`${ADMIN_GATEWAY_BASE}/api/admin/v1/accounts`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ADMIN_TOKEN}`,
    },
    body: JSON.stringify({
      username,
      password,
      fullName: `Fault Test ${suffix}`,
      phone: '0901234567',
      email,
      postedBalanceVnd: String(initialBalanceVnd),
    }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, `Failed to create customer: ${text}`);
  return { ...JSON.parse(text), username, email, password };
}

async function loginCustomer(username, password) {
  const res = await fetch(`${GATEWAY_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Login failed: ${text}`);
  return JSON.parse(text).accessToken;
}

function seedStudentAndObligation(testId, amountVnd) {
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

async function fetchOtpFromMailpit(recipientEmail) {
  return eventually(async () => {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
    if (!res.ok) return null;
    const json = await res.json();
    for (const msg of json.messages ?? []) {
      const isRecipient = msg.To?.some((t) => t.Address === recipientEmail);
      if (!isRecipient) continue;
      const detailRes = await fetch(`${MAILPIT_BASE}/api/v1/message/${msg.ID}`);
      if (!detailRes.ok) continue;
      const detail = await detailRes.json();
      const bodyText = detail.Text || detail.HTML || '';
      const match =
        /verification code is ([0-9]{6})\b/.exec(bodyText) || bodyText.match(/\b\d{6}\b/);
      if (match) return match[1] || match[0];
    }
    return null;
  }, `Fetch OTP for ${recipientEmail}`);
}

async function initiatePayment(token, studentId, obligationId) {
  const res = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId,
      invoiceId: obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, `Initiate payment failed: ${text}`);
  return JSON.parse(text);
}

async function submitOtp(token, paymentId, otpCode) {
  const res = await fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentId}/verify-otp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp: otpCode }),
  });
  const text = await res.text();
  assert.equal(res.status, 202, `Verify OTP failed: ${text}`);
  return JSON.parse(text);
}

function assertSucceededInvariants({
  paymentId,
  payerId,
  obligationId,
  initialBalance,
  amountVnd,
}) {
  const expectedFinalBalance = BigInt(initialBalance) - BigInt(amountVnd);

  assert.equal(
    psql('payment_user', 'payment_db', `SELECT status FROM payments WHERE id = '${paymentId}';`),
    'SUCCEEDED',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT status FROM payment_sagas WHERE id = '${paymentId}';`,
    ),
    'COMPLETED',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'account.command.capture-funds.v1';`,
    ),
    '1',
    'Must emit exactly 1 capture-funds command',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'account.command.release-funds.v1';`,
    ),
    '0',
    'Must emit 0 release-funds commands on succeeded payment',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'ledger.command.post-journal.v1';`,
    ),
    '1',
    'Must emit exactly 1 post-journal command',
  );

  const accRow = psql(
    'account_user',
    'account_db',
    `SELECT posted_balance_vnd || ':' || reserved_vnd || ':' || (posted_balance_vnd - reserved_vnd) FROM accounts WHERE customer_id = '${payerId}';`,
  );
  assert.equal(accRow, `${expectedFinalBalance}:0:${expectedFinalBalance}`);

  assert.equal(
    psql(
      'account_user',
      'account_db',
      `SELECT COUNT(*) || ':' || COALESCE(MAX(status), '') FROM fund_reservations WHERE id = '${paymentId}';`,
    ),
    '1:CAPTURED',
  );

  assert.equal(
    psql(
      'ledger_user',
      'ledger_db',
      `SELECT COUNT(*) || ':' || COALESCE(MAX(operation), '') FROM journals WHERE payment_id = '${paymentId}';`,
    ),
    '1:CAPTURE',
  );
  assert.equal(
    psql(
      'ledger_user',
      'ledger_db',
      `SELECT SUM(CASE WHEN je.signed_amount_vnd > 0 THEN je.signed_amount_vnd ELSE 0 END) || ':' || SUM(CASE WHEN je.signed_amount_vnd < 0 THEN -je.signed_amount_vnd ELSE 0 END) || ':' || SUM(je.signed_amount_vnd)
       FROM journal_entries je JOIN journals j ON j.id = je.journal_id
       WHERE j.payment_id = '${paymentId}';`,
    ),
    `${amountVnd}:${amountVnd}:0`,
  );

  assert.equal(
    tuitionDb(`SELECT outcome FROM confirmation_operations WHERE payment_id = '${paymentId}';`),
    'ACCEPTED',
  );
  assert.equal(
    tuitionDb(`SELECT COUNT(*) FROM settlements WHERE payment_id = '${paymentId}';`),
    '1',
  );
  assert.equal(tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`), 'PAID');
}

function assertFailedClosedInvariants({ paymentId, payerId, obligationId, initialBalance }) {
  assert.equal(
    psql('payment_user', 'payment_db', `SELECT status FROM payments WHERE id = '${paymentId}';`),
    'FAILED',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'account.command.capture-funds.v1';`,
    ),
    '0',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'account.command.release-funds.v1';`,
    ),
    '1',
  );
  assert.equal(
    psql(
      'payment_user',
      'payment_db',
      `SELECT COUNT(*) FROM payment_outbox_events WHERE aggregate_id = '${paymentId}' AND event_type = 'ledger.command.post-journal.v1';`,
    ),
    '0',
  );

  const accRow = psql(
    'account_user',
    'account_db',
    `SELECT posted_balance_vnd || ':' || reserved_vnd || ':' || (posted_balance_vnd - reserved_vnd) FROM accounts WHERE customer_id = '${payerId}';`,
  );
  assert.equal(accRow, `${initialBalance}:0:${initialBalance}`);

  assert.equal(
    psql(
      'account_user',
      'account_db',
      `SELECT COUNT(*) || ':' || COALESCE(MAX(status), '') FROM fund_reservations WHERE id = '${paymentId}';`,
    ),
    '1:RELEASED',
  );

  assert.equal(
    psql(
      'ledger_user',
      'ledger_db',
      `SELECT COUNT(*) FROM journals WHERE payment_id = '${paymentId}';`,
    ),
    '0',
  );

  assert.equal(
    tuitionDb(`SELECT outcome FROM confirmation_operations WHERE payment_id = '${paymentId}';`),
    'CLOSED',
  );
  assert.equal(
    tuitionDb(`SELECT COUNT(*) FROM settlements WHERE payment_id = '${paymentId}';`),
    '0',
  );
  assert.equal(tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`), 'OPEN');
}

const universityProxy = createUniversityFaultProxy();
const callbackProxy = createCallbackFaultProxy();
let overrideFilePath = null;
let scenario1CapturedCallback = null;
let scenario1Context = null;

before(async () => {
  await new Promise((resolve) => universityProxy.server.listen(0, '0.0.0.0', resolve));
  await new Promise((resolve) => callbackProxy.server.listen(0, '0.0.0.0', resolve));

  const tuitionProxyPort = universityProxy.server.address().port;
  const callbackProxyPort = callbackProxy.server.address().port;

  overrideFilePath = path.join(os.tmpdir(), `ibanking-fault-override-${process.pid}.yaml`);
  fs.writeFileSync(
    overrideFilePath,
    [
      'services:',
      '  payment-service:',
      '    environment:',
      `      TUITION_BASE_URL: http://host.docker.internal:${tuitionProxyPort}`,
      '      TUITION_TIMEOUT_MS: 1500',
      '      TUITION_WINDOW_SECONDS: 14',
      '      WORK_POLL_MS: 300',
      '  tuition:',
      '    environment:',
      `      BANKING_BASE_URL: http://host.docker.internal:${callbackProxyPort}`,
      '      WORK_POLL_MS: 300',
      '',
    ].join('\n'),
    'utf8',
  );

  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE_FILE,
      '-f',
      overrideFilePath,
      'up',
      '-d',
      'payment-service',
      'tuition',
      '--wait',
    ],
    { stdio: 'pipe', timeout: 120000 },
  );
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'restart', 'gateway'], {
    stdio: 'pipe',
    timeout: 30000,
  });

  await eventually(async () => {
    const res = await fetch(`${GATEWAY_BASE}/health/ready`, { signal: AbortSignal.timeout(2000) });
    return res.status === 200;
  }, 'Gateway readiness after proxy override');
});

after(async () => {
  try {
    execFileSync(
      'docker',
      ['compose', '-f', COMPOSE_FILE, 'up', '-d', 'payment-service', 'tuition', '--wait'],
      { stdio: 'pipe', timeout: 120000 },
    );
    execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'restart', 'gateway'], {
      stdio: 'pipe',
      timeout: 30000,
    });
  } finally {
    universityProxy.server.close();
    callbackProxy.server.close();
    if (overrideFilePath && fs.existsSync(overrideFilePath)) {
      fs.unlinkSync(overrideFilePath);
    }
  }
});

test('Scenario 1A: University commits ACCEPTED, PUT & GET HTTP responses drop and callback is lost -> inquiry recovers SUCCEEDED cleanly', async () => {
  const initialBalance = 5000000;
  const amountVnd = 700000;
  const customer = await createCustomer(initialBalance);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(
    crypto.randomBytes(4).toString('hex'),
    amountVnd,
  );

  const initiated = await initiatePayment(token, studentId, obligationId);
  const paymentId = initiated.paymentId.toLowerCase();
  const otp = await fetchOtpFromMailpit(customer.email);

  universityProxy.state.dropPutAfterAcceptCommit.add(paymentId);
  universityProxy.state.dropInquiryResponsesRemaining.set(paymentId, 1);
  callbackProxy.state.dropCallbacksFor.add(paymentId);

  await submitOtp(token, paymentId, otp);

  // Verify the proxy dropped the PUT *after* University committed ACCEPTED, and dropped 1st GET inquiry
  await eventually(
    () =>
      universityProxy.state.droppedPutPayments.has(paymentId) &&
      universityProxy.state.droppedInquiryPayments.has(paymentId) &&
      callbackProxy.state.droppedCallbackAttempts >= 1,
    'PUT drop after ACCEPTED commit, 1st GET inquiry drop, and callback drop',
    25000,
    200,
  );

  // Immediately verify Banking did NOT prematurely release the hold or fail the payment
  const midResStatus = psql(
    'account_user',
    'account_db',
    `SELECT status FROM fund_reservations WHERE id = '${paymentId}';`,
  );
  assert.notEqual(midResStatus, 'RELEASED', 'Hold must NEVER be released on uncertain HTTP drop');

  // Wait for 2nd GET inquiry retry to recover SUCCEEDED
  await eventually(
    () =>
      psql(
        'payment_user',
        'payment_db',
        `SELECT status FROM payments WHERE id = '${paymentId}';`,
      ) === 'SUCCEEDED',
    'Payment recovery to SUCCEEDED via authoritative inquiry',
    30000,
    300,
  );

  assertSucceededInvariants({
    paymentId,
    payerId: customer.customerId,
    obligationId,
    initialBalance,
    amountVnd,
  });

  scenario1CapturedCallback = callbackProxy.state.capturedCallbacks.get(paymentId) ?? null;
  scenario1Context = {
    paymentId,
    payerId: customer.customerId,
    obligationId,
    initialBalance,
    amountVnd,
  };
  assert.ok(scenario1CapturedCallback, 'Expected real signed callback payload to be captured');
});

test('Scenario 1B: Delayed ACCEPTED callback & duplicate replay arriving AFTER SUCCEEDED remain idempotent', async () => {
  assert.ok(scenario1CapturedCallback && scenario1Context, 'Requires Scenario 1A context');
  const { paymentId } = scenario1Context;
  callbackProxy.state.dropCallbacksFor.delete(paymentId);

  for (let i = 0; i < 2; i += 1) {
    const res = await fetch(`${PAYMENT_DIRECT_BASE}/internal/v1/university/tuition-outcomes`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: scenario1CapturedCallback.headers.authorization,
      },
      body: scenario1CapturedCallback.rawBody,
    });
    assert.equal(res.status, 204, `Delayed/duplicate callback #${i + 1} must return 204`);
  }

  assertSucceededInvariants(scenario1Context);
});

test('Scenario 2A: Prolonged University outage within acceptUntil keeps durable AWAIT_UNIVERSITY & HELD, then converges to SUCCEEDED on recovery', async () => {
  const initialBalance = 5000000;
  const amountVnd = 500000;
  const customer = await createCustomer(initialBalance);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(
    crypto.randomBytes(4).toString('hex'),
    amountVnd,
  );

  const initiated = await initiatePayment(token, studentId, obligationId);
  const paymentId = initiated.paymentId.toLowerCase();
  const otp = await fetchOtpFromMailpit(customer.email);

  universityProxy.state.outage = true;
  const blockedBefore = universityProxy.state.blockedRequests;

  await submitOtp(token, paymentId, otp);

  // Hold outage for multiple retry attempts (~7s, still inside 14s TUITION_WINDOW_SECONDS)
  await eventually(
    () => {
      const row = psql(
        'payment_user',
        'payment_db',
        `SELECT current_step || ':' || status || ':' || attempts FROM payment_sagas WHERE id = '${paymentId}';`,
      );
      const [, status, attemptsStr] = row.split(':');
      return (
        status === 'RUNNING' &&
        Number(attemptsStr) >= 3 &&
        universityProxy.state.blockedRequests > blockedBefore + 1
      );
    },
    'Saga durable retries during prolonged University outage',
    10000,
    300,
  );

  assert.equal(
    psql('payment_user', 'payment_db', `SELECT status FROM payments WHERE id = '${paymentId}';`),
    'AWAITING_UNIVERSITY',
  );
  assert.equal(
    psql(
      'account_user',
      'account_db',
      `SELECT status FROM fund_reservations WHERE id = '${paymentId}';`,
    ),
    'ACTIVE',
  );
  assert.equal(
    tuitionDb(`SELECT COUNT(*) FROM confirmation_operations WHERE payment_id = '${paymentId}';`),
    '0',
    'University must have 0 confirmation records during total outage',
  );

  // Restore University connectivity within window
  universityProxy.state.outage = false;

  await eventually(
    () =>
      psql(
        'payment_user',
        'payment_db',
        `SELECT status FROM payments WHERE id = '${paymentId}';`,
      ) === 'SUCCEEDED',
    'Payment convergence to SUCCEEDED after University recovery',
    30000,
    300,
  );

  assertSucceededInvariants({
    paymentId,
    payerId: customer.customerId,
    obligationId,
    initialBalance,
    amountVnd,
  });
});

test('Scenario 2B: Prolonged University outage past acceptUntil never unsafely compensates early, closes via /closure on recovery, and handles late callbacks safely', async () => {
  const initialBalance = 5000000;
  const amountVnd = 400000;
  const customer = await createCustomer(initialBalance);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(
    crypto.randomBytes(4).toString('hex'),
    amountVnd,
  );

  const initiated = await initiatePayment(token, studentId, obligationId);
  const paymentId = initiated.paymentId.toLowerCase();
  const otp = await fetchOtpFromMailpit(customer.email);

  universityProxy.state.outage = true;
  await submitOtp(token, paymentId, otp);

  // Wait until accept_until has been populated AND strictly elapsed while University stays DOWN
  const acceptUntilIso = await eventually(
    () =>
      psql(
        'payment_user',
        'payment_db',
        `SELECT COALESCE(to_char(accept_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') FROM payments WHERE id = '${paymentId}';`,
      ),
    'accept_until persisted on Payment',
  );
  const waitMs = Math.max(0, new Date(acceptUntilIso).getTime() - Date.now()) + 2500;
  await new Promise((r) => setTimeout(r, waitMs));

  // Verify WHILE University is still unreachable PAST acceptUntil:
  // ambiguous outage must NOT release hold or mark FAILED!
  assert.equal(
    psql('payment_user', 'payment_db', `SELECT status FROM payments WHERE id = '${paymentId}';`),
    'AWAITING_UNIVERSITY',
    'Payment must remain AWAITING_UNIVERSITY while University is unreachable even past acceptUntil',
  );
  assert.equal(
    psql(
      'account_user',
      'account_db',
      `SELECT status FROM fund_reservations WHERE id = '${paymentId}';`,
    ),
    'ACTIVE',
    'Hold must remain ACTIVE while University outcome is ambiguous during outage',
  );

  // Restore University after acceptUntil elapsed -> closure protocol must close cleanly & release hold
  universityProxy.state.outage = false;

  await eventually(
    () =>
      psql(
        'payment_user',
        'payment_db',
        `SELECT status FROM payments WHERE id = '${paymentId}';`,
      ) === 'FAILED',
    'Safe closure and compensation to FAILED after University recovery past acceptUntil',
    30000,
    300,
  );

  assertFailedClosedInvariants({
    paymentId,
    payerId: customer.customerId,
    obligationId,
    initialBalance,
  });

  // Late callback tests after closure / terminal FAILED
  const fingerprint = psql(
    'payment_user',
    'payment_db',
    `SELECT request_fingerprint FROM payments WHERE id = '${paymentId}';`,
  );
  assert.ok(fingerprint, 'Payment requestFingerprint must exist');

  const lateClosedRes = await fetch(
    `${PAYMENT_DIRECT_BASE}/internal/v1/university/tuition-outcomes`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${CALLBACK_TOKEN}`,
      },
      body: JSON.stringify({
        eventId: crypto.randomUUID(),
        result: {
          outcome: 'CLOSED',
          bankId: PARTNER_BANK_ID,
          paymentId,
          requestFingerprint: fingerprint,
          recordedAt: new Date().toISOString(),
          code: 'ACCEPTANCE_WINDOW_ELAPSED',
        },
      }),
    },
  );
  assert.equal(
    lateClosedRes.status,
    204,
    'Late CLOSED callback after FAILED must be idempotent 204',
  );

  const lateAcceptedRes = await fetch(
    `${PAYMENT_DIRECT_BASE}/internal/v1/university/tuition-outcomes`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${CALLBACK_TOKEN}`,
      },
      body: JSON.stringify({
        eventId: crypto.randomUUID(),
        result: {
          outcome: 'ACCEPTED',
          bankId: PARTNER_BANK_ID,
          paymentId,
          requestFingerprint: fingerprint,
          recordedAt: new Date().toISOString(),
          settlementId: crypto.randomUUID(),
        },
      }),
    },
  );
  assert.equal(
    lateAcceptedRes.status,
    204,
    'Late ACCEPTED callback after terminal FAILED must return safely without mutating state',
  );

  // Invariants must remain completely intact after all late callbacks
  assertFailedClosedInvariants({
    paymentId,
    payerId: customer.customerId,
    obligationId,
    initialBalance,
  });
});
