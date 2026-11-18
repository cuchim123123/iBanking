import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { test } from 'node:test';

const COMPOSE_FILE = 'compose.microservices.yaml';
const GATEWAY_BASE = 'http://127.0.0.1:8080';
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

  const res = await fetch(`${GATEWAY_BASE}/api/admin/v1/accounts`, {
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
  const verifyRes = await fetch(`${GATEWAY_BASE}/api/v1/payments/${payment.paymentId}/verify-otp`, {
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

  // Stop account-service container right before verify-otp to simulate participant outage
  composeAction('stop', 'account-service');

  try {
    const verifyRes = await fetch(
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
  } finally {
    composeAction('start', 'payment-service');
  }
});
