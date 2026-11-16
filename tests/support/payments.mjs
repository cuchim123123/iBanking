import assert from 'node:assert/strict';
import { endpoint, eventually, sql } from './compose.mjs';

export function payerFixture() {
  const payerId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const username = 'test-' + payerId;
  const email = payerId + '@example.test';
  sql(
    'banking-db',
    `INSERT INTO customers (id, username, password_hash, full_name, phone, email)
    SELECT '${payerId}', '${username}', password_hash, 'Payment Test', phone, '${email}' FROM customers WHERE username = 'demo';
    INSERT INTO accounts (id, customer_id, role, posted_balance_vnd)
    VALUES ('${accountId}', '${payerId}', 'PAYER', 1000000)`,
  );
  return { payerId, accountId, username, email };
}

export function obligationFixture() {
  const invoiceId = crypto.randomUUID();
  const studentId = 'T-' + invoiceId;
  sql(
    'student-db',
    `INSERT INTO students (mssv, full_name) VALUES ('${studentId}', 'Payment Test Student')`,
  );
  sql(
    'tuition-db',
    `INSERT INTO student_snapshots (mssv, full_name) VALUES ('${studentId}', 'Payment Test Student');
    INSERT INTO obligations (id, mssv, amount_vnd, version, status)
    VALUES ('${invoiceId}', '${studentId}', 800000, '1', 'OPEN')`,
  );
  return { invoiceId, studentId, acceptedTermsVersion: 'v1' };
}

export function paymentFixture() {
  return { ...payerFixture(), ...obligationFixture() };
}

export async function paymentClient(fixture) {
  const login = await fetch(endpoint('banking', '/api/v1/auth/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: JSON.stringify({ username: fixture.username, password: 'local-tuition-demo' }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(login.status, 200);
  const { accessToken } = await login.json();
  const base = endpoint('banking', '/api/v1/payments');
  const mailpit = endpoint('mailpit', '/mailpit/api/v1/messages');

  async function command(path, body, key) {
    return fetch(base.href + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + accessToken,
        connection: 'close',
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  }
  async function messages() {
    const result = await fetch(mailpit, { signal: AbortSignal.timeout(5000) });
    assert.equal(result.status, 200);
    return (await result.json()).messages;
  }

  const { studentId, invoiceId, acceptedTermsVersion } = fixture;
  const initiation = { studentId, invoiceId, acceptedTermsVersion };
  async function issue(terms = initiation) {
    const before = new Set((await messages()).map((message) => message.ID));
    const key = crypto.randomUUID();
    const [first, duplicate] = await Promise.all([
      command('', terms, key),
      command('', terms, key),
    ]);
    assert.equal(first.status, 201);
    assert.equal(duplicate.status, 201);
    const payment = await first.json();
    assert.deepEqual(await duplicate.json(), payment);
    assert.equal(first.headers.get('location'), '/api/v1/payments/' + payment.paymentId);
    const matching = async () =>
      (await messages()).filter(
        (message) =>
          !before.has(message.ID) &&
          message.To.some((address) => address.Address === fixture.email) &&
          message.Subject === 'iBanking tuition payment verification',
      );
    await eventually(
      async () => (await matching()).length >= 1,
      'Expected OTP verification email from outbox',
    );
    const newMessages = await matching();
    assert.equal(newMessages.length, 1, 'same-key initiation must send one email');
    const detail = await fetch(new URL('/mailpit/api/v1/message/' + newMessages[0].ID, mailpit), {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(detail.status, 200);
    const code = /verification code is ([0-9]{6})\b/.exec((await detail.json()).Text)?.[1];
    assert.ok(code, 'verification email must contain a six-digit code');
    assert.match(payment.paymentId, /^[a-f0-9-]{36}$/);
    return { paymentId: payment.paymentId, key, code };
  }
  return { accessToken, base, command, issue, messages, initiation };
}
