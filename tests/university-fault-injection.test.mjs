import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { assertFinancialState } from './support/assert-financial-state.mjs';

const COMPOSE_FILE = 'compose.microservices.yaml';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
const ADMIN_GATEWAY_BASE = 'http://127.0.0.1:8081';
const MAILPIT_BASE = 'http://127.0.0.1:8025';
const PAYMENT_DIRECT_BASE = 'http://127.0.0.1:3101';
const TUITION_DIRECT_BASE = 'http://127.0.0.1:3102';
const ADMIN_TOKEN = 'dev_admin_api_token_for_local_compose_only';
const CALLBACK_TOKEN = 'dev_tuition_callback_token_for_local_only';
const PARTNER_BANK_ID = 'test-bank';

const execFileAsync = promisify(execFile);

function composeArguments(service, cmd) {
  return ['compose', '-f', COMPOSE_FILE, 'exec', '-T', service, ...cmd];
}

function psqlArguments(dbUser, dbName, query) {
  return ['psql', '-U', dbUser, '-d', dbName, '-X', '-v', 'ON_ERROR_STOP=1', '-At', '-c', query];
}

function composeExec(service, ...cmd) {
  return execFileSync('docker', composeArguments(service, cmd), {
    encoding: 'utf8',
    timeout: 30000,
  }).trim();
}

function psql(dbUser, dbName, query) {
  return composeExec('banking-db', ...psqlArguments(dbUser, dbName, query));
}

function studentDb(query) {
  return composeExec('student-db', ...psqlArguments('student_user', 'student_db', query));
}

function tuitionDb(query) {
  return composeExec('tuition-db', ...psqlArguments('tuition_user', 'tuition_db', query));
}

async function readFinancialDatabase(service, dbUser, dbName, query) {
  const args = composeArguments(service, psqlArguments(dbUser, dbName, query));
  const { stdout } = await execFileAsync('docker', args, { encoding: 'utf8', timeout: 30000 });
  return stdout.trim();
}

const financialReaders = {
  queryBanking: (...args) => readFinancialDatabase('banking-db', ...args),
  queryUniversity: (query) =>
    readFinancialDatabase('tuition-db', 'tuition_user', 'tuition_db', query),
  bankId: PARTNER_BANK_ID,
};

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
  const res = await fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentId}/otp/verify`, {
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

const universityProxy = createUniversityFaultProxy();
const callbackProxy = createCallbackFaultProxy();
let overrideFilePath = null;
let scenario1CapturedCallback = null;
let scenario1Context = null;

function recreatePartnerServices(...overrideArgs) {
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      COMPOSE_FILE,
      ...overrideArgs,
      'up',
      '-d',
      '--no-deps',
      '--no-build',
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
}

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

  recreatePartnerServices('-f', overrideFilePath);

  await eventually(async () => {
    const res = await fetch(`${GATEWAY_BASE}/health/ready`, { signal: AbortSignal.timeout(2000) });
    return res.status === 200;
  }, 'Gateway readiness after proxy override');
});

after(async () => {
  try {
    recreatePartnerServices();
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
  const fixture = {
    paymentId,
    payerId: customer.customerId,
    accountId: customer.accountId,
    obligationId,
    studentId,
    initialBalance,
    amountVnd,
  };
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

  await assertFinancialState(financialReaders, fixture, 'SUCCEEDED');

  scenario1CapturedCallback = callbackProxy.state.capturedCallbacks.get(paymentId) ?? null;
  scenario1Context = fixture;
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
    await assertFinancialState(financialReaders, scenario1Context, 'SUCCEEDED');
  }
});

test('Scenario 2A: Prolonged University outage within acceptUntil keeps durable AWAIT_UNIVERSITY & HELD, then converges to SUCCEEDED on recovery', async (t) => {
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
  const fixture = {
    paymentId,
    payerId: customer.customerId,
    accountId: customer.accountId,
    obligationId,
    studentId,
    initialBalance,
    amountVnd,
  };
  const otp = await fetchOtpFromMailpit(customer.email);

  t.after(() => {
    universityProxy.state.outage = false;
  });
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

  await assertFinancialState(financialReaders, fixture, 'HELD');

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

  await assertFinancialState(financialReaders, fixture, 'SUCCEEDED');
});

test('Scenario 2B: Prolonged University outage past acceptUntil never unsafely compensates early, closes via /closure on recovery, and handles late callbacks safely', async (t) => {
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
  const fixture = {
    paymentId,
    payerId: customer.customerId,
    accountId: customer.accountId,
    obligationId,
    studentId,
    initialBalance,
    amountVnd,
  };
  const otp = await fetchOtpFromMailpit(customer.email);

  t.after(() => {
    universityProxy.state.outage = false;
  });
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
  const cutoff = new Date(acceptUntilIso).toISOString();
  await eventually(
    () =>
      tuitionDb(
        `SELECT clock_timestamp() >= '${cutoff}'::timestamptz + interval '2500 milliseconds';`,
      ) === 't',
    'University database clock passes the pinned acceptance deadline while the route is down',
  );

  await assertFinancialState(financialReaders, fixture, 'HELD');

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

  const { universityEvidence } = await assertFinancialState(financialReaders, fixture, 'CLOSED');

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
        result: universityEvidence,
      }),
    },
  );
  assert.equal(
    lateClosedRes.status,
    204,
    'Late CLOSED callback after FAILED must be idempotent 204',
  );

  await assertFinancialState(financialReaders, fixture, 'CLOSED');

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
          requestFingerprint: universityEvidence.requestFingerprint,
          recordedAt: new Date().toISOString(),
          settlementId: crypto.randomUUID(),
        },
      }),
    },
  );
  assert.equal(lateAcceptedRes.status, 409, 'Contradictory late acceptance must be rejected');

  // Invariants must remain completely intact after all late callbacks
  await assertFinancialState(financialReaders, fixture, 'CLOSED');
});

test(
  'Scenario 3: Authorized operator redrive recovers a dropped closure callback exactly once',
  {
    skip:
      !process.env.RECONCILIATION_OPERATOR_TOKEN &&
      'Operator credential is required for live redrive',
  },
  async (t) => {
    const initialBalance = 5000000;
    const amountVnd = 400000;
    const customer = await createCustomer(initialBalance);
    const token = await loginCustomer(customer.username, customer.password);
    const { studentId, obligationId } = seedStudentAndObligation(
      crypto.randomBytes(4).toString('hex'),
      amountVnd,
    );
    const { paymentId: initiatedId } = await initiatePayment(token, studentId, obligationId);
    const paymentId = initiatedId.toLowerCase();
    const fixture = {
      paymentId,
      payerId: customer.customerId,
      accountId: customer.accountId,
      obligationId,
      studentId,
      initialBalance,
      amountVnd,
    };
    const otp = await fetchOtpFromMailpit(customer.email);
    universityProxy.state.outage = true;
    callbackProxy.state.dropCallbacksFor.add(paymentId);
    t.after(() => {
      universityProxy.state.outage = false;
      callbackProxy.state.dropCallbacksFor.delete(paymentId);
    });
    const previousDropped = callbackProxy.state.droppedCallbackAttempts;
    await submitOtp(token, paymentId, otp);

    // Interrupt normal progress only when no worker owns the attempt.
    await eventually(
      () =>
        psql(
          'payment_user',
          'payment_db',
          `UPDATE payment_sagas SET status = 'STALLED' WHERE id = '${paymentId}'
       AND current_step = 'AWAIT_UNIVERSITY' AND status = 'RUNNING' AND claim_token IS NULL
     RETURNING id;`,
        ).startsWith(paymentId),
      'Worker relinquishes the interrupted attempt',
    );
    const envelope = psql(
      'payment_user',
      'payment_db',
      `SELECT request_envelope::text FROM payments WHERE id = '${paymentId}';`,
    );
    const cutoff = new Date(JSON.parse(envelope).acceptUntil).toISOString();
    await eventually(
      () =>
        tuitionDb(
          `SELECT clock_timestamp() >= '${cutoff}'::timestamptz + interval '2500 milliseconds';`,
        ) === 't',
      'University clock permits durable closure',
    );
    await assertFinancialState(financialReaders, fixture, 'HELD');

    const confirmations = `${TUITION_DIRECT_BASE}/v1/banks/${PARTNER_BANK_ID}/tuition-confirmations`;
    const universityHeaders = { authorization: 'Bearer dev_partner_token_for_local_compose_only' };
    const readExport = async (incremental, cursor) => {
      const url = new URL(confirmations);
      url.searchParams.set('limit', '1');
      if (incremental) url.searchParams.set('mode', 'incremental');
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await fetch(url, { headers: universityHeaders });
      assert.equal(response.status, 200);
      return response.json();
    };
    const legacy = await readExport(false, null);
    assert.equal(Object.hasOwn(legacy, 'resumeCursor'), false);
    let page = await readExport(true, null);
    assert.deepEqual(page.items, legacy.items);
    assert.equal(page.nextCursor, legacy.nextCursor);
    while (page.nextCursor) {
      assert.equal(page.resumeCursor, page.nextCursor);
      assert.ok(page.items.every((item) => item.paymentId !== paymentId));
      page = await readExport(true, page.nextCursor);
    }
    const completedCursor = page.resumeCursor;
    assert.equal(typeof completedCursor, 'string');
    assert.deepEqual((await readExport(true, completedCursor)).items, []);

    const closure = await fetch(`${confirmations}/${paymentId}/closure`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...universityHeaders,
      },
      body: envelope,
    });
    assert.equal(closure.status, 200);
    const result = await closure.json();
    assert.equal(result.outcome, 'CLOSED');
    const resumed = await readExport(true, completedCursor);
    assert.deepEqual(resumed.items, [result]);
    assert.equal(resumed.nextCursor, null);
    assert.deepEqual((await readExport(true, resumed.resumeCursor)).items, []);
    await eventually(
      () => callbackProxy.state.droppedCallbackAttempts > previousDropped,
      'Callback proxy drops the University closure',
    );
    universityProxy.state.outage = false;

    const request = {
      requestId: crypto.randomUUID(),
      paymentId,
      actor: 'fault-fixture-operator',
      reason: 'Recover dropped University closure',
    };
    const redrive = (operatorToken, body = request) =>
      fetch(`${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/redrive/payment`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ADMIN_TOKEN}`,
          ...(operatorToken && { 'x-operator-token': operatorToken }),
        },
        body: JSON.stringify(body),
      });
    assert.equal((await redrive()).status, 401);
    assert.equal((await redrive(ADMIN_TOKEN)).status, 401);
    const manualAudit = await fetch(`${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/terminals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({ actor: 'fault-fixture-admin', cursor: completedCursor }),
    });
    assert.equal(manualAudit.status, 200, await manualAudit.text());
    assert.equal(
      psql(
        'reconciliation_user',
        'reconciliation_db',
        `SELECT count(*) FROM work_redrives WHERE id = '${request.requestId}';`,
      ),
      '0',
    );
    assert.equal(
      psql(
        'payment_user',
        'payment_db',
        `SELECT status || ':' || (outcome_evidence IS NULL)::text
       FROM payments WHERE id = '${paymentId}';`,
      ),
      'AWAITING_UNIVERSITY:true',
    );

    const applied = await redrive(process.env.RECONCILIATION_OPERATOR_TOKEN);
    const appliedBody = await applied.text();
    assert.equal(applied.status, 200, appliedBody);
    assert.equal(JSON.parse(appliedBody).outcome, 'APPLIED');
    await eventually(
      () =>
        psql(
          'payment_user',
          'payment_db',
          `SELECT status FROM payments WHERE id = '${paymentId}';`,
        ) === 'FAILED',
      'Owner finishes the recovered release',
    );
    await assertFinancialState(financialReaders, fixture, 'CLOSED');

    const replay = await redrive(process.env.RECONCILIATION_OPERATOR_TOKEN);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).outcome, 'REPLAY');
    assert.equal(
      (
        await redrive(process.env.RECONCILIATION_OPERATOR_TOKEN, {
          ...request,
          reason: 'Conflicting replay',
        })
      ).status,
      409,
    );
    assert.equal(
      psql(
        'reconciliation_user',
        'reconciliation_db',
        `SELECT count(*) FROM work_redrives WHERE id = '${request.requestId}';`,
      ),
      '1',
    );
    await assertFinancialState(financialReaders, fixture, 'CLOSED');
  },
);
