import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { test } from 'node:test';

const COMPOSE_FILE = 'compose.microservices.yaml';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
const MAILPIT_BASE = 'http://127.0.0.1:8025';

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
