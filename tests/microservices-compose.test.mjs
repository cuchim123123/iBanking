import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { assertFinancialState } from './support/assert-financial-state.mjs';

const COMPOSE_FILE = 'compose.microservices.yaml';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
const ADMIN_GATEWAY_BASE = 'http://127.0.0.1:8081';
const MAILPIT_BASE = 'http://127.0.0.1:8025';
const ADMIN_TOKEN = 'dev_admin_api_token_for_local_compose_only';

function composeExec(service, ...cmd) {
  return execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'exec', '-T', service, ...cmd], {
    encoding: 'utf8',
    timeout: 30000,
  }).trim();
}

function composeAction(action, service) {
  return execFileSync('docker', ['compose', '-f', COMPOSE_FILE, action, service], {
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

function tryPsql(dbUser, dbName, query) {
  try {
    return {
      success: true,
      output: psql(dbUser, dbName, query),
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
    };
  }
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

async function assertRecoveredSettlement(
  customer,
  paymentId,
  obligation,
  initialBalance,
  amountVnd,
) {
  await assertFinancialState(
    { queryBanking: psql, queryUniversity: tuitionDb, bankId: 'test-bank' },
    {
      paymentId,
      payerId: customer.customerId,
      accountId: customer.accountId,
      ...obligation,
      initialBalance,
      amountVnd,
    },
    'SUCCEEDED',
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

async function eventually(
  check,
  description = 'Condition not met',
  timeout = 30000,
  interval = 500,
) {
  const deadline = Date.now() + timeout;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await check();
      if (res) return res;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(
    `${description} (timeout ${timeout}ms): ${lastErr?.message || 'check returned falsy'}`,
  );
}

async function createCustomerAccount(testId, initialBalanceVnd = 5000000) {
  const username = `payer_e2e_${testId}`;
  const email = `payer_${testId}@e2e.test`;
  const password = 'TestPassword123!';

  const res = await fetch(`${ADMIN_GATEWAY_BASE}/api/admin/v1/accounts`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ADMIN_TOKEN}`,
    },
    body: JSON.stringify({
      username,
      password,
      fullName: `E2E Test Payer ${testId}`,
      phone: '0901234567',
      email,
      postedBalanceVnd: String(initialBalanceVnd),
    }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, `Failed to create customer: ${text}`);
  const data = JSON.parse(text);
  return { ...data, username, email, password };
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

// -----------------------------------------------------------------------------
// Test 1: Service Readiness & Gateway HTTP Probes
// -----------------------------------------------------------------------------
test('1. Service Readiness & Gateway HTTP Probes', async () => {
  // Edge Gateway probes
  const gatewayRes = await fetch(`${GATEWAY_BASE}/health/ready`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(gatewayRes.status, 200, 'Gateway /health/ready must return 200');
  const gwJson = await gatewayRes.json();
  assert.equal(gwJson.status, 'ok');

  // Mailpit probe
  const mailpitRes = await fetch(`${MAILPIT_BASE}/api/v1/messages`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(mailpitRes.status, 200, 'Mailpit API must return 200');

  // Mongo replica set probe
  const rsOk = composeExec('banking-read-mongo', 'mongosh', '--quiet', '--eval', 'rs.status().ok');
  assert.equal(rsOk, '1', 'MongoDB replica set rs0 must be healthy');

  // Kafka broker probe
  const kafkaApi = composeExec(
    'kafka',
    '/opt/kafka/bin/kafka-broker-api-versions.sh',
    '--bootstrap-server',
    'localhost:9092',
  );
  assert.match(
    kafkaApi,
    /kafka:9092|localhost:9092/i,
    'Kafka broker must report active broker api versions',
  );
});

// -----------------------------------------------------------------------------
// Test 2: Multi-Logical DB RBAC Isolation
// -----------------------------------------------------------------------------
test('2. Multi-Logical DB RBAC Isolation across Microservices', () => {
  // account_user must connect to account_db, but be rejected from payment_db, ledger_db, verification_db
  assert.equal(
    tryPsql('account_user', 'account_db', 'SELECT current_user;').output,
    'account_user',
  );
  assert.equal(
    tryPsql('account_user', 'payment_db', 'SELECT 1;').success,
    false,
    'account_user must not access payment_db',
  );
  assert.equal(
    tryPsql('account_user', 'ledger_db', 'SELECT 1;').success,
    false,
    'account_user must not access ledger_db',
  );
  assert.equal(
    tryPsql('account_user', 'verification_db', 'SELECT 1;').success,
    false,
    'account_user must not access verification_db',
  );

  // payment_user must connect to payment_db, but be rejected from account_db and ledger_db
  assert.equal(
    tryPsql('payment_user', 'payment_db', 'SELECT current_user;').output,
    'payment_user',
  );
  assert.equal(
    tryPsql('payment_user', 'account_db', 'SELECT 1;').success,
    false,
    'payment_user must not access account_db',
  );
  assert.equal(
    tryPsql('payment_user', 'ledger_db', 'SELECT 1;').success,
    false,
    'payment_user must not access ledger_db',
  );

  // ledger_user must connect to ledger_db, but be rejected from payment_db and account_db
  assert.equal(tryPsql('ledger_user', 'ledger_db', 'SELECT current_user;').output, 'ledger_user');
  assert.equal(
    tryPsql('ledger_user', 'payment_db', 'SELECT 1;').success,
    false,
    'ledger_user must not access payment_db',
  );
  assert.equal(
    tryPsql('ledger_user', 'account_db', 'SELECT 1;').success,
    false,
    'ledger_user must not access account_db',
  );
});

// -----------------------------------------------------------------------------
// Test 3: Live Distributed Saga Payment (Happy Path)
// -----------------------------------------------------------------------------
test('3. Live Distributed Saga Payment (Gateway -> Auth -> Saga -> Invariants)', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 5000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  // 1. Tuition lookup through Gateway
  const lookupRes = await fetch(`${GATEWAY_BASE}/api/v1/students/${studentId}/tuition`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(lookupRes.status, 200);
  const lookupData = await lookupRes.json();
  assert.equal(lookupData.status, 'OPEN');

  // 2. Initiate Payment through Gateway
  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();
  assert.equal(payment.status, 'PENDING_OTP');

  // 3. Retrieve OTP from Mailpit
  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
  assert.match(otpCode, /^\d{6}$/);

  // 4. Verify OTP through Gateway
  // Verify legacy /verify-otp returns 404 and new /otp/verify succeeds
  const legacyVerifyRes = await fetch(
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
  assert.strictEqual(legacyVerifyRes.status, 404, 'Legacy /verify-otp must return 404 Not Found');

  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp: otpCode }),
  });
  assert.equal(verifyRes.status, 202);
  const verifyData = await verifyRes.json();
  assert.equal(verifyData.status, 'PROCESSING');

  // 5. Await Distributed Saga completion to SUCCEEDED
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
    30000,
    500,
  );

  assert.equal(finalStatus.status, 'SUCCEEDED');

  // 6. Verify Database Invariants
  const accBal = psql(
    'account_user',
    'account_db',
    `SELECT posted_balance_vnd, reserved_vnd FROM accounts WHERE customer_id = '${customer.customerId}';`,
  );
  assert.equal(
    accBal,
    '4500000|0',
    'INV-001: Payer balance must deduct 500,000 VND and reserved must return to 0',
  );

  const resStatus = psql(
    'account_user',
    'account_db',
    `SELECT status FROM fund_reservations WHERE id = '${payment.paymentId}';`,
  );
  assert.equal(resStatus, 'CAPTURED');

  const oblStatus = tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`);
  assert.equal(oblStatus, 'PAID', 'INV-002: Obligation must be PAID');

  const journalCount = psql(
    'ledger_user',
    'ledger_db',
    `SELECT count(*) FROM journals j JOIN journal_entries e ON j.id = e.journal_id WHERE j.payment_id = '${payment.paymentId}';`,
  );
  assert.equal(
    journalCount,
    '2',
    'INV-003: Double-entry ledger journal must have exactly 2 entries',
  );

  // 7. Verify MongoDB Projection
  const mongoRaw = await eventually(async () => {
    const out = mongoQuery(
      'payment_history_cases',
      JSON.stringify({ paymentId: payment.paymentId }),
    );
    return out && out.includes(payment.paymentId) ? out : null;
  }, 'MongoDB projection to capture payment case');
  assert.match(mongoRaw, /SUCCEEDED/);
});

// -----------------------------------------------------------------------------
// Test 4: Live Chaos Drill 1: Temporary Participant Outage (account-service)
// -----------------------------------------------------------------------------
test('4. Live Chaos Drill 1: Temporary participant outage (account-service) & Kafka buffering', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 5000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  // Initiate payment while account-service is online (so wallet check succeeds)
  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();

  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);

  // Stop account-service container right before otp/verify to simulate participant outage
  composeAction('stop', 'account-service');

  try {
    const verifyRes = await fetch(
      `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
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
    assert.equal(verifyRes.status, 202);

    // Verify payment is safely held in PROCESSING while command is buffered in Kafka
    await new Promise((r) => setTimeout(r, 2000));
    const midRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const midStatus = await midRes.json();
    assert.equal(
      midStatus.status,
      'PROCESSING',
      'Payment must stay in PROCESSING while participant is offline',
    );

    assert.equal(
      psql(
        'account_user',
        'account_db',
        `SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE id = '${customer.accountId}';`,
      ),
      '5000000:0',
      'An offline Account must leave the wallet untouched before processing its queued command',
    );

    // Restart account-service container
    composeAction('start', 'account-service');

    // Eventually, account-service consumes the buffered Kafka command and completes forward
    const finalStatus = await eventually(
      async () => {
        const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!sRes.ok) return null;
        const body = await sRes.json();
        return body.status === 'SUCCEEDED' ? body : null;
      },
      'Payment to reach SUCCEEDED after account-service recovered',
      35000,
      500,
    );

    assert.equal(finalStatus.status, 'SUCCEEDED');
    await assertRecoveredSettlement(
      customer,
      payment.paymentId,
      { studentId, obligationId },
      5000000n,
      500000n,
    );
  } finally {
    composeAction('start', 'account-service');
    // Ensure account-service is ready for subsequent test steps
    await eventually(
      async () => {
        const r = await fetch(`${GATEWAY_BASE}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: customer.username, password: customer.password }),
        });
        return r.status === 200;
      },
      'Wait for account-service to recover in cleanup',
      20000,
      500,
    );
  }
});

// -----------------------------------------------------------------------------
// Test 5: Live Chaos Drill 2: Point-of-No-Return Ledger Outage & Forward Recovery
// -----------------------------------------------------------------------------
test('5. Live Chaos Drill 2: Point-of-No-Return Ledger Outage & Forward Recovery', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 5000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  // Stop ledger-service: capture and university settlement will succeed, but post-ledger will wait
  composeAction('stop', 'ledger-service');

  try {
    const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
    assert.equal(initRes.status, 201);
    const payment = await initRes.json();

    const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
    const verifyRes = await fetch(
      `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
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
    assert.equal(verifyRes.status, 202);

    // Verify point-of-no-return hold: University is PAID and Account has CAPTURED funds
    await eventually(
      async () => {
        const obl = tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`);
        const res = psql(
          'account_user',
          'account_db',
          `SELECT status FROM fund_reservations WHERE id = '${payment.paymentId}';`,
        );
        return obl === 'PAID' && res === 'CAPTURED';
      },
      'Point-of-No-Return reached (University PAID, Account CAPTURED)',
      25000,
      500,
    );

    assert.equal(
      psql(
        'ledger_user',
        'ledger_db',
        `SELECT count(*) FROM journals WHERE payment_id = '${payment.paymentId}';`,
      ),
      '0',
      'Ledger outage must leave the captured payment awaiting its journal',
    );
    assert.equal(
      psql(
        'payment_user',
        'payment_db',
        `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
      ),
      'PROCESSING',
      'The capture may precede accounting, while Payment completion requires the durable journal',
    );

    // Restart ledger-service to execute forward recovery
    composeAction('start', 'ledger-service');

    const finalStatus = await eventually(
      async () => {
        const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!sRes.ok) return null;
        const body = await sRes.json();
        return body.status === 'SUCCEEDED' ? body : null;
      },
      'Payment to finalize to SUCCEEDED after ledger-service recovered',
      30000,
      500,
    );

    assert.equal(finalStatus.status, 'SUCCEEDED');

    // Confirm ledger journal entry was posted
    const journalCount = psql(
      'ledger_user',
      'ledger_db',
      `SELECT count(*) FROM journals j JOIN journal_entries e ON j.id = e.journal_id WHERE j.payment_id = '${payment.paymentId}';`,
    );
    assert.equal(journalCount, '2');
    await assertRecoveredSettlement(
      customer,
      payment.paymentId,
      { studentId, obligationId },
      5000000n,
      500000n,
    );
  } finally {
    composeAction('start', 'ledger-service');
  }
});

// -----------------------------------------------------------------------------
// Test 6: Live Chaos Drill 3: Orchestrator Crash & Recovery
// -----------------------------------------------------------------------------
test('6. Live Chaos Drill 3: Orchestrator Crash & Saga Lease Recovery', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 5000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();

  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);

  try {
    const verifyRes = await fetch(
      `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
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
    assert.equal(verifyRes.status, 202);

    // Abruptly kill orchestrator (SIGKILL) mid-flight
    composeAction('kill', 'payment-service');

    await new Promise((r) => setTimeout(r, 2000));

    // Restart orchestrator
    composeAction('start', 'payment-service');

    // Verify the recovered PaymentSagaRunner picks up the saga and completes to SUCCEEDED
    const finalStatus = await eventually(
      async () => {
        const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!sRes.ok) return null;
        const body = await sRes.json();
        return body.status === 'SUCCEEDED' ? body : null;
      },
      'Payment to complete SUCCEEDED after payment-service orchestrator recovery',
      45000,
      500,
    );

    assert.equal(finalStatus.status, 'SUCCEEDED');
    await assertRecoveredSettlement(
      customer,
      payment.paymentId,
      { studentId, obligationId },
      5000000n,
      500000n,
    );
  } finally {
    composeAction('start', 'payment-service');
  }
});

// -----------------------------------------------------------------------------
// Test 7: Live Concurrency Drill 1: Mutual Exclusion on Tuition Obligation (INV-002)
// -----------------------------------------------------------------------------
test('7. Live Concurrency Drill 1: Mutual Exclusion on Tuition Obligation (INV-002)', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customerA = await createCustomerAccount(`${testId}_a`, 5000000);
  const customerB = await createCustomerAccount(`${testId}_b`, 5000000);
  const tokenA = await loginCustomer(customerA.username, customerA.password);
  const tokenB = await loginCustomer(customerB.username, customerB.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  // Both customers initiate payment for the exact same tuition obligation
  const initResA = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tokenA}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId,
      invoiceId: obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  const initResB = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tokenB}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId,
      invoiceId: obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });

  assert.equal(initResA.status, 201);
  assert.equal(initResB.status, 201);
  const paymentA = await initResA.json();
  const paymentB = await initResB.json();

  // Fetch unique OTPs sent to separate customer email inboxes
  const [otpA, otpB] = await Promise.all([
    fetchOtpFromMailpit(paymentA.paymentId, customerA.email),
    fetchOtpFromMailpit(paymentB.paymentId, customerB.email),
  ]);

  // Race both customers verifying OTP to trigger concurrent saga execution
  const [verifyA, verifyB] = await Promise.all([
    fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentA.paymentId}/otp/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokenA}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: otpA }),
    }),
    fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentB.paymentId}/otp/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokenB}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: otpB }),
    }),
  ]);

  assert.equal(verifyA.status, 202);
  assert.equal(verifyB.status, 202);

  // Await terminal state for both payments
  const [statusA, statusB] = await Promise.all([
    eventually(
      async () => {
        const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentA.paymentId}`, {
          headers: { authorization: `Bearer ${tokenA}` },
        });
        if (!sRes.ok) return null;
        const b = await sRes.json();
        return b.status === 'SUCCEEDED' || b.status === 'FAILED' ? b : null;
      },
      'Payment A terminal state',
      35000,
      500,
    ),
    eventually(
      async () => {
        const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${paymentB.paymentId}`, {
          headers: { authorization: `Bearer ${tokenB}` },
        });
        if (!sRes.ok) return null;
        const b = await sRes.json();
        return b.status === 'SUCCEEDED' || b.status === 'FAILED' ? b : null;
      },
      'Payment B terminal state',
      35000,
      500,
    ),
  ]);

  // Invariant Assertion (INV-002): Exactly one payment may succeed, the other MUST fail
  const terminalStatuses = [statusA.status, statusB.status];
  assert.ok(
    terminalStatuses.includes('SUCCEEDED'),
    `At least one payment must succeed (got ${terminalStatuses.join(', ')})`,
  );
  assert.ok(
    terminalStatuses.includes('FAILED'),
    `The conflicting payment must fail with INVOICE_ALREADY_PAID (got ${terminalStatuses.join(', ')})`,
  );

  // Exactly 1 SUCCEEDED payment exists in payment_db for this obligation (INV-002)
  const succeededCount = psql(
    'payment_user',
    'payment_db',
    `SELECT count(*) FROM payments WHERE obligation_id = '${obligationId}' AND status = 'SUCCEEDED';`,
  );
  assert.equal(succeededCount, '1', 'Exactly one payment may settle the obligation (INV-002)');

  const failedCount = psql(
    'payment_user',
    'payment_db',
    `SELECT count(*) FROM payments WHERE obligation_id = '${obligationId}' AND status = 'FAILED';`,
  );
  assert.equal(failedCount, '1', 'Conflicting payment must be marked FAILED (INV-002)');

  // Obligation in tuition_db must be PAID
  const oblStatus = tuitionDb(`SELECT status FROM obligations WHERE id = '${obligationId}';`);
  assert.equal(oblStatus, 'PAID');
});

// -----------------------------------------------------------------------------
// Test 8: Live Concurrency Drill 2: Balance Isolation Under Concurrent Overdraft Attempts (INV-001)
// -----------------------------------------------------------------------------
test('8. Live Concurrency Drill 2: Balance Isolation Under Concurrent Overdraft Attempts (INV-001)', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  // Initial balance is 1,000,000 VND
  const customer = await createCustomerAccount(testId, 1000000);
  const token = await loginCustomer(customer.username, customer.password);

  // Two independent student obligations of 800,000 VND each (total 1,600,000 VND > 1,000,000 VND)
  const seed1 = seedStudentAndObligation(`${testId}_a`, 800000);
  const seed2 = seedStudentAndObligation(`${testId}_b`, 800000);

  // Initiate Payment 1 and fetch OTP immediately before initiating Payment 2
  const initRes1 = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId: seed1.studentId,
      invoiceId: seed1.obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  assert.equal(initRes1.status, 201);
  const payment1 = await initRes1.json();
  const otp1 = await fetchOtpFromMailpit(payment1.paymentId, customer.email);

  // Initiate Payment 2 and fetch its fresh OTP
  const initRes2 = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      studentId: seed2.studentId,
      invoiceId: seed2.obligationId,
      acceptedTermsVersion: '2026.1',
    }),
  });
  assert.equal(initRes2.status, 201);
  const payment2 = await initRes2.json();

  // Fetch the latest OTP message from Mailpit
  const otp2 = await eventually(async () => {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
    if (!res.ok) return null;
    const json = await res.json();
    for (const msg of json.messages ?? []) {
      const isRecipient = msg.To?.some((t) => t.Address === customer.email);
      if (isRecipient) {
        const detailRes = await fetch(`${MAILPIT_BASE}/api/v1/message/${msg.ID}`);
        if (!detailRes.ok) continue;
        const detail = await detailRes.json();
        const bodyText = detail.Text || detail.HTML || '';
        const match =
          /verification code is ([0-9]{6})\b/.exec(bodyText) || bodyText.match(/\b\d{6}\b/);
        const code = match ? match[1] || match[0] : null;
        if (code && code !== otp1) return code;
      }
    }
    return null;
  }, `Fetch second OTP distinct from ${otp1}`);

  // Concurrently verify OTP for both payments
  const [verify1, verify2] = await Promise.all([
    fetch(`${GATEWAY_BASE}/api/v1/payments/${payment1.paymentId}/otp/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: otp1 }),
    }),
    fetch(`${GATEWAY_BASE}/api/v1/payments/${payment2.paymentId}/otp/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: otp2 }),
    }),
  ]);

  assert.equal(verify1.status, 202);
  assert.equal(verify2.status, 202);

  // Await terminal state for both payments
  const [status1, status2] = await Promise.all([
    eventually(
      async () => {
        const res = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment1.paymentId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) return null;
        const b = await res.json();
        return b.status === 'SUCCEEDED' || b.status === 'FAILED' ? b : null;
      },
      'Payment 1 terminal state',
      35000,
      500,
    ),
    eventually(
      async () => {
        const res = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment2.paymentId}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) return null;
        const b = await res.json();
        return b.status === 'SUCCEEDED' || b.status === 'FAILED' ? b : null;
      },
      'Payment 2 terminal state',
      35000,
      500,
    ),
  ]);

  // Invariant assertion (INV-001): Exactly one succeeded, one failed due to insufficient funds
  const terminalStatuses = [status1.status, status2.status];
  assert.ok(
    terminalStatuses.includes('SUCCEEDED'),
    `One payment must succeed (got ${terminalStatuses.join(', ')})`,
  );
  assert.ok(
    terminalStatuses.includes('FAILED'),
    `One payment must fail due to overdraft protection (got ${terminalStatuses.join(', ')})`,
  );

  // Verify account balance in account_db: strictly non-negative, posted balance = 200,000 VND
  const accountRow = psql(
    'account_user',
    'account_db',
    `SELECT posted_balance_vnd, reserved_vnd FROM accounts WHERE id = '${customer.accountId}';`,
  );
  const [postedVnd, reservedVnd] = accountRow.split('|').map((s) => BigInt(s));
  assert.equal(postedVnd, 200000n, 'Posted balance must be exactly 200,000 VND');
  assert.equal(reservedVnd, 0n, 'Reserved balance must be 0 VND');
  assert.ok(postedVnd >= 0n, 'Invariant INV-001 satisfied: balance is non-negative');
});

// -----------------------------------------------------------------------------
// Test 9: Live Reconciliation Drill: Automated Accounting Lag & Settlement Verification
// -----------------------------------------------------------------------------
test('9. Live Reconciliation Drill: Automated Accounting Lag & Settlement Verification', async () => {
  // Public :8080 gateway must block internal admin & reconciliation routes (VER-GW-01)
  const blockedAdmin = await fetch(`${GATEWAY_BASE}/api/admin/v1/accounts`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.ok(blockedAdmin.status === 403 || blockedAdmin.status === 404);
  const blockedRecon = await fetch(`${GATEWAY_BASE}/api/v1/reconciliation/status`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.ok(blockedRecon.status === 403 || blockedRecon.status === 404);

  // Probe reconciliation health & status endpoint via internal admin gateway (:8081)
  const statusRes = await fetch(`${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/status`, {
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  assert.equal(
    statusRes.status,
    200,
    'Reconciliation /status must return 200 with admin bearer token',
  );
  const statusBody = await statusRes.json();
  assert.equal(typeof statusBody.unresolvedDiscrepanciesCount, 'number');

  // Create a successful payment to audit
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 3000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 600000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();

  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp: otpCode }),
  });
  assert.equal(verifyRes.status, 202);

  const finalStatus = await eventually(
    async () => {
      const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!sRes.ok) return null;
      const b = await sRes.json();
      return b.status === 'SUCCEEDED' ? b : null;
    },
    'Payment to complete SUCCEEDED for reconciliation audit',
    30000,
    500,
  );
  assert.equal(finalStatus.status, 'SUCCEEDED');

  // Trigger accounting lag audit across payment and ledger via internal admin gateway
  const lagAuditRes = await fetch(
    `${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/audit/accounting-lag`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        paymentIds: [payment.paymentId],
        thresholdSeconds: 1,
      }),
    },
  );
  assert.equal(lagAuditRes.status, 200);
  const lagResult = await lagAuditRes.json();
  assert.equal(
    lagResult.healthyCount,
    1,
    'Accounting lag audit must detect healthy matching journal',
  );
  assert.equal(
    lagResult.laggingCount,
    0,
    'No lagging payments should be detected for completed payment',
  );

  // Trigger orphan hold audit via internal admin gateway
  const orphanAuditRes = await fetch(
    `${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/audit/orphan-holds`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        paymentIds: [payment.paymentId],
        thresholdMinutes: 1,
      }),
    },
  );
  assert.equal(orphanAuditRes.status, 200);
  const orphanResult = await orphanAuditRes.json();
  assert.equal(orphanResult.orphanCount, 0, 'No orphan holds for fully settled payment');
  assert.equal(orphanResult.releasedCount, 0, 'No holds released');

  const autoReleaseRes = await fetch(
    `${ADMIN_GATEWAY_BASE}/api/v1/reconciliation/audit/orphan-holds`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({ paymentIds: [payment.paymentId], autoRelease: true }),
    },
  );
  assert.equal(autoReleaseRes.status, 400, 'Reconciliation cannot request direct release');
});

// -----------------------------------------------------------------------------
// Test 10: Partner API Gateway Isolation, Auth, Route Allowlist, Rate Limit & Duplicate Callbacks
// -----------------------------------------------------------------------------
test('10. Partner Gateway: Isolation, Auth, Route Allowlist, Rate Limit & Duplicate Callbacks', async () => {
  // 1. Partner Gateway must NOT expose public host ports
  const partnerPorts = JSON.parse(
    execFileSync(
      'docker',
      [
        'inspect',
        '-f',
        '{{json .NetworkSettings.Ports}}',
        'ibanking-microservices-partner-gateway-1',
      ],
      { encoding: 'utf8' },
    ),
  );
  const publishedBindings = Object.values(partnerPorts).filter((v) => v !== null);
  assert.deepEqual(publishedBindings, [], 'partner-gateway must not publish host ports');

  // 2. tuition container must share zero Docker networks with payment-service & route via partner-gateway
  const tuitionUrl = composeExec('tuition', 'printenv', 'BANKING_BASE_URL');
  assert.equal(tuitionUrl, 'http://partner-gateway');

  const tuitionNetworks = Object.keys(
    JSON.parse(
      execFileSync(
        'docker',
        ['inspect', '-f', '{{json .NetworkSettings.Networks}}', 'ibanking-microservices-tuition-1'],
        { encoding: 'utf8' },
      ),
    ),
  );
  const paymentNetworks = Object.keys(
    JSON.parse(
      execFileSync(
        'docker',
        [
          'inspect',
          '-f',
          '{{json .NetworkSettings.Networks}}',
          'ibanking-microservices-payment-service-1',
        ],
        { encoding: 'utf8' },
      ),
    ),
  );
  const sharedNetworks = tuitionNetworks.filter((n) => paymentNetworks.includes(n));
  assert.deepEqual(
    sharedNetworks,
    [],
    `tuition and payment-service must share 0 Docker networks, found: ${sharedNetworks.join(', ')}`,
  );

  // 3. Direct-access prevention + Gateway edge security checks executed from inside tuition container
  const payInspect = JSON.parse(
    execFileSync(
      'docker',
      [
        'inspect',
        '-f',
        '{{json .NetworkSettings.Networks}}',
        'ibanking-microservices-payment-service-1',
      ],
      { encoding: 'utf8' },
    ),
  );
  const isolatedIps = ['ibanking-microservices_partner-backend', 'ibanking-microservices_edge']
    .map((net) => payInspect[net]?.IPAddress)
    .filter(Boolean);

  const probeScript = `
    (async () => {
      const checks = {};
      try {
        await fetch('http://payment-service:3101/internal/v1/university/tuition-outcomes', { signal: AbortSignal.timeout(1500) });
        checks.directDns = 'REACHABLE';
      } catch (e) {
        checks.directDns = 'BLOCKED:' + (e.cause?.code || e.name);
      }
      checks.isolatedIpResults = [];
      for (const ip of ${JSON.stringify(isolatedIps)}) {
        try {
          await fetch('http://' + ip + ':3101/internal/v1/university/tuition-outcomes', { signal: AbortSignal.timeout(1500) });
          checks.isolatedIpResults.push('REACHABLE:' + ip);
        } catch (e) {
          checks.isolatedIpResults.push('BLOCKED:' + (e.cause?.code || e.name));
        }
      }
      checks.healthExternal = (await fetch('http://partner-gateway/health/ready')).status;
      checks.disallowedRoute = (await fetch('http://partner-gateway/api/v1/payments')).status;
      checks.disallowedMethod = (await fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', { method: 'GET' })).status;
      checks.missingAuth = (await fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })).status;
      checks.wrongAuth = (await fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', {
        method: 'POST',
        headers: { authorization: 'Bearer invalid-partner-secret', 'content-type': 'application/json' },
        body: '{}',
      })).status;
      checks.wrongContentType = (await fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', {
        method: 'POST',
        headers: {
          authorization: 'Bearer dev_tuition_callback_token_for_local_only',
          'content-type': 'text/plain',
        },
        body: '{}',
      })).status;
      console.log(JSON.stringify(checks));
    })();
  `;
  const checks = JSON.parse(composeExec('tuition', 'node', '-e', probeScript));
  assert.match(checks.directDns, /^BLOCKED:/, 'tuition must not resolve payment-service directly');
  for (const res of checks.isolatedIpResults) {
    assert.match(res, /^BLOCKED:/, 'tuition must not reach payment-service isolated network IPs');
  }
  assert.equal(checks.healthExternal, 404, '/health/ready must not be exposed on :80');
  assert.equal(checks.disallowedRoute, 404, 'Customer/non-webhook routes must return 404');
  assert.equal(checks.disallowedMethod, 405, 'Non-POST method must return 405');
  assert.equal(checks.missingAuth, 401, 'Missing Bearer token must return 401');
  assert.equal(checks.wrongAuth, 401, 'Invalid Bearer token must return 401');
  assert.equal(checks.wrongContentType, 415, 'Non-JSON Content-Type must return 415');

  // 4. Complete E2E payment (proving outbound tuition-egress + inbound partner-gateway) and replay duplicate callbacks
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 3000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 450000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();

  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);
  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp: otpCode }),
  });
  assert.equal(verifyRes.status, 202);

  await eventually(async () => {
    const sRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!sRes.ok) return null;
    const b = await sRes.json();
    return b.status === 'SUCCEEDED' ? b : null;
  }, 'Payment completion through partner-gateway & tuition-egress');

  const confirmationResultJson = tuitionDb(
    `SELECT result::text FROM confirmation_operations WHERE payment_id = '${payment.paymentId}';`,
  );
  const callbackEnvelope = JSON.stringify({
    eventId: crypto.randomUUID(),
    result: JSON.parse(confirmationResultJson),
  });

  const duplicateScript = `
    (async () => {
      const statuses = [];
      for (let i = 0; i < 2; i++) {
        const res = await fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', {
          method: 'POST',
          headers: {
            authorization: 'Bearer dev_tuition_callback_token_for_local_only',
            'content-type': 'application/json',
          },
          body: ${JSON.stringify(callbackEnvelope)},
        });
        statuses.push(res.status);
      }
      console.log(JSON.stringify(statuses));
    })();
  `;
  const duplicateStatuses = JSON.parse(composeExec('tuition', 'node', '-e', duplicateScript));
  assert.deepEqual(
    duplicateStatuses,
    [204, 204],
    'Duplicate authorized callbacks via partner-gateway must return idempotent 204',
  );

  await assertRecoveredSettlement(
    customer,
    payment.paymentId,
    { studentId, obligationId },
    3000000n,
    450000n,
  );

  // Verify zero duplicate capture / ledger entries
  assert.equal(
    psql(
      'account_user',
      'account_db',
      `SELECT posted_balance_vnd || ':' || reserved_vnd FROM accounts WHERE customer_id = '${customer.customerId}';`,
    ),
    '2550000:0',
  );
  assert.equal(
    psql(
      'ledger_user',
      'ledger_db',
      `SELECT COUNT(*) FROM journals WHERE payment_id = '${payment.paymentId}';`,
    ),
    '1',
  );

  // 5. Rate limiting: burst exceeding PARTNER_GATEWAY_RATE_LIMIT + BURST must trigger 429 + Retry-After
  await new Promise((r) => setTimeout(r, 1100));
  const rateScript = `
    (async () => {
      const results = await Promise.all(
        Array.from({ length: 30 }, () =>
          fetch('http://partner-gateway/internal/v1/university/tuition-outcomes', {
            method: 'POST',
            headers: {
              authorization: 'Bearer dev_tuition_callback_token_for_local_only',
              'content-type': 'application/json',
            },
            body: '{}',
          }).then((r) => ({ status: r.status, retryAfter: r.headers.get('retry-after') }))
        )
      );
      console.log(JSON.stringify(results));
    })();
  `;
  const rateResults = JSON.parse(composeExec('tuition', 'node', '-e', rateScript));
  const limited = rateResults.filter((r) => r.status === 429);
  assert.ok(limited.length > 0, 'Burst beyond partner-gateway limit must return HTTP 429');
  assert.ok(
    limited.every((r) => r.retryAfter === '1'),
    'Rate-limited 429 responses must include Retry-After: 1',
  );
});

// -----------------------------------------------------------------------------
// Test 11: Partner Gateway Outage & Callback Retry Recovery
// -----------------------------------------------------------------------------
test('11. Partner Gateway Outage & Retry Recovery', async () => {
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 3000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 400000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();
  const otpCode = await fetchOtpFromMailpit(payment.paymentId, customer.email);

  // Stop partner-gateway before University delivers callback
  composeAction('stop', 'partner-gateway');
  try {
    const verifyRes = await fetch(
      `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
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
    assert.equal(verifyRes.status, 202);

    // Wait for tuition to commit ACCEPTED and fail >= 1 CALLBACK delivery attempt while partner-gateway is down
    await eventually(() => {
      const row = tuitionDb(
        `SELECT attempts FROM work WHERE payment_id = '${payment.paymentId}' AND operation = 'CALLBACK';`,
      );
      return Number(row || '0') >= 1;
    }, 'tuition CALLBACK work retrying while partner-gateway is stopped');
  } finally {
    execFileSync(
      'docker',
      [
        'compose',
        '-f',
        COMPOSE_FILE,
        'up',
        '-d',
        '--no-deps',
        '--no-build',
        '--wait',
        'partner-gateway',
      ],
      { encoding: 'utf8', timeout: 60000 },
    );
  }

  // After partner-gateway recovers, CALLBACK work drains cleanly to DONE and payment converges to SUCCEEDED
  await eventually(() => {
    const status = tuitionDb(
      `SELECT status FROM work WHERE payment_id = '${payment.paymentId}' AND operation = 'CALLBACK';`,
    );
    return status === 'DONE';
  }, 'tuition CALLBACK work to complete after partner-gateway recovery');

  const finalPaymentStatus = await eventually(() => {
    const st = psql(
      'payment_user',
      'payment_db',
      `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
    );
    return st === 'SUCCEEDED' ? st : null;
  }, 'Payment to reach SUCCEEDED after gateway recovery');
  assert.equal(finalPaymentStatus, 'SUCCEEDED');
  await assertRecoveredSettlement(
    customer,
    payment.paymentId,
    { studentId, obligationId },
    3000000n,
    400000n,
  );
});

// -----------------------------------------------------------------------------
// Test 12: Redis Ephemeral Storage, Network Isolation & Restart -> OTP Reissue E2E
// -----------------------------------------------------------------------------
test('12. Redis Network Isolation, Dropped Ephemeral Tables & Restart -> Fail-Closed -> OTP Reissue E2E', async () => {
  // 1. Verify obsolete ephemeral OTP PG tables are absent in verification_db and otp_issuances exists in payment_db
  const verTables = psql(
    'verification_user',
    'verification_db',
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('otp_challenges', 'otp_delivery_payloads', 'consumer_inbox');`,
  );
  assert.equal(verTables, '');

  const payIssuanceTable = psql(
    'payment_user',
    'payment_db',
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'otp_issuances';`,
  );
  assert.equal(payIssuanceTable, 'otp_issuances');

  // 2. Verify non-authorized containers (e.g. ledger-service, notification-service, tuition) cannot reach redis:6379
  const probeScript = `
    const dns = require('node:dns').promises;
    dns.lookup('redis').then(() => {
      console.log('REACHABLE');
    }).catch((e) => {
      console.log('ISOLATED:' + e.code);
    });
  `;
  const ledgerProbe = composeExec('ledger-service', 'node', '-e', probeScript);
  assert.match(ledgerProbe, /^ISOLATED:/);
  const notifProbe = composeExec('notification-service', 'node', '-e', probeScript);
  assert.match(notifProbe, /^ISOLATED:/);
  const tuitionProbe = composeExec('tuition', 'node', '-e', probeScript);
  assert.match(tuitionProbe, /^ISOLATED:/);

  // 3. Initiate payment -> deliver initial OTP -> restart volatile Redis -> old OTP fails closed (409 OTP_REISSUE_REQUIRED) -> reissue -> SUCCEEDED
  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 3000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 600000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();
  const initialOtp = await fetchOtpFromMailpit(payment.paymentId, customer.email);

  // Restart volatile Redis (no RDB/AOF)
  composeAction('restart', 'redis');
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', '--wait', 'redis'], {
    encoding: 'utf8',
    timeout: 60000,
  });
  await eventually(
    async () => {
      const [paymentReady, accountReady] = await Promise.all([
        fetch('http://127.0.0.1:3101/health/ready'),
        fetch('http://127.0.0.1:3105/health/ready'),
      ]);
      if (!paymentReady.ok || !accountReady.ok) return false;
      composeExec(
        'verification-service',
        'wget',
        '-q',
        '--spider',
        'http://127.0.0.1:3108/health/ready',
      );
      return true;
    },
    'Redis clients in payment, account, and verification services did not become ready after Redis restart',
    15000,
    250,
  );

  // Submitting old OTP after volatile Redis restart must fail closed with 409 OTP_REISSUE_REQUIRED while keeping PENDING_OTP
  const lostVerifyRes = await fetch(
    `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: initialOtp }),
    },
  );
  assert.equal(lostVerifyRes.status, 409);
  const lostVerifyBody = await lostVerifyRes.json();
  assert.equal(lostVerifyBody.error?.code, 'OTP_REISSUE_REQUIRED');

  const statusMid = psql(
    'payment_user',
    'payment_db',
    `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
  );
  assert.equal(statusMid, 'PENDING_OTP');

  // Reissue a fresh OTP challenge -> delivers a second email to Mailpit
  const reissueRes = await fetch(
    `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/reissue`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: '{}',
    },
  );
  assert.equal(reissueRes.status, 200);
  const reissueBody = await reissueRes.json();
  assert.equal(reissueBody.status, 'PENDING_OTP');

  // Wait for 2nd Mailpit message for this recipient and extract its 6-digit OTP
  const reissuedOtp = await eventually(async () => {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/messages`);
    if (!res.ok) return null;
    const json = await res.json();
    const matches = (json.messages ?? []).filter((m) =>
      m.To?.some((t) => t.Address === customer.email),
    );
    if (matches.length < 2) return null;
    const newest = matches[0];
    const detailRes = await fetch(`${MAILPIT_BASE}/api/v1/message/${newest.ID}`);
    if (!detailRes.ok) return null;
    const detail = await detailRes.json();
    const text = detail.Text ?? detail.HTML ?? '';
    const otpMatch = text.match(/\b(\d{6})\b/);
    return otpMatch ? otpMatch[1] : null;
  }, 'Reissued OTP email arrival in Mailpit');

  const verifyOkRes = await fetch(
    `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp: reissuedOtp }),
    },
  );
  assert.equal(verifyOkRes.status, 202);

  const settledStatus = await eventually(() => {
    const st = psql(
      'payment_user',
      'payment_db',
      `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
    );
    return st === 'SUCCEEDED' ? st : null;
  }, 'Payment settlement completion after OTP reissue');
  assert.equal(settledStatus, 'SUCCEEDED');
  await assertRecoveredSettlement(
    customer,
    payment.paymentId,
    { studentId, obligationId },
    3000000n,
    600000n,
  );
});

// =============================================================================
// 13. Debezium WAL CDC Connectors, Slot Isolation & Restart Fault Recovery
// =============================================================================
test('13. Debezium WAL CDC: 5 Banking Connectors RUNNING, Zero University CDC & Restart Recovery', async () => {
  const DEBEZIUM_BASE = 'http://127.0.0.1:8083';
  const expectedConnectors = [
    'payment-outbox-connector',
    'account-outbox-connector',
    'ledger-outbox-connector',
    'verification-outbox-connector',
    'notification-outbox-connector',
  ];

  // 1. Verify exactly the 5 Banking connectors are registered and RUNNING
  const listRes = await fetch(`${DEBEZIUM_BASE}/connectors`);
  assert.equal(listRes.status, 200);
  const connectors = await listRes.json();
  for (const name of expectedConnectors) {
    assert.ok(connectors.includes(name), `Missing Debezium connector ${name}`);
    const statusRes = await fetch(`${DEBEZIUM_BASE}/connectors/${name}/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.connector?.state, 'RUNNING', `Connector ${name} not RUNNING`);
    assert.ok(
      Array.isArray(status.tasks) &&
        status.tasks.length > 0 &&
        status.tasks.every((t) => t.state === 'RUNNING'),
      `Connector ${name} task not RUNNING`,
    );
  }
  assert.equal(
    connectors.some((n) => n.includes('tuition') || n.includes('student')),
    false,
    'University must remain strictly REST/Webhook with zero Debezium connectors',
  );

  // 2. Verify 5 active logical replication slots on banking-db and 0 on tuition-db/student-db
  const bankingSlots = psql(
    'ibanking_admin',
    'postgres',
    `SELECT count(*) FROM pg_replication_slots WHERE slot_name LIKE 'debezium_%_outbox_slot' AND active = true;`,
  );
  assert.equal(Number(bankingSlots), 5);

  const tuitionSlots = tuitionDb(`SELECT count(*) FROM pg_replication_slots;`);
  const studentSlots = studentDb(`SELECT count(*) FROM pg_replication_slots;`);
  assert.equal(Number(tuitionSlots), 0);
  assert.equal(Number(studentSlots), 0);

  // 3. Restart debezium-connect mid-flight and confirm clean recovery + full E2E payment settlement
  composeAction('restart', 'debezium-connect');
  await eventually(
    async () => {
      for (const name of expectedConnectors) {
        const res = await fetch(`${DEBEZIUM_BASE}/connectors/${name}/status`);
        if (!res.ok) return false;
        const st = await res.json();
        if (st.connector?.state !== 'RUNNING') return false;
        if (!st.tasks?.length || !st.tasks.every((t) => t.state === 'RUNNING')) return false;
      }
      return true;
    },
    'All 5 Debezium connectors did not recover to RUNNING after restart',
    60000,
    1000,
  );

  const testId = crypto.randomUUID().slice(0, 8);
  const customer = await createCustomerAccount(testId, 3000000);
  const token = await loginCustomer(customer.username, customer.password);
  const { studentId, obligationId } = seedStudentAndObligation(testId, 500000);

  const initRes = await fetch(`${GATEWAY_BASE}/api/v1/payments`, {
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
  assert.equal(initRes.status, 201);
  const payment = await initRes.json();
  const otp = await fetchOtpFromMailpit(payment.paymentId, customer.email);

  // Verify legacy /verify-otp returns 404 and new /otp/verify succeeds
  const legacyVerifyRes = await fetch(
    `${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/verify-otp`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ otp }),
    },
  );
  assert.strictEqual(legacyVerifyRes.status, 404, 'Legacy /verify-otp must return 404 Not Found');

  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/otp/verify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ otp }),
  });
  assert.equal(verifyRes.status, 202);

  const finalStatus = await eventually(() => {
    const st = psql(
      'payment_user',
      'payment_db',
      `SELECT status FROM payments WHERE id = '${payment.paymentId}';`,
    );
    return st === 'SUCCEEDED' ? st : null;
  }, 'Payment settlement via restored Debezium WAL CDC after Connect restart');
  assert.equal(finalStatus, 'SUCCEEDED');
  await assertRecoveredSettlement(
    customer,
    payment.paymentId,
    { studentId, obligationId },
    3000000n,
    500000n,
  );
});
