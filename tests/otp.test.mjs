import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateOtp } from '../dist/apps/banking/src/payments/domain/otp.js';
import { Payment } from '../dist/apps/banking/src/payments/domain/payment.js';
import { VerifyOtpCommand } from '../dist/apps/banking/src/payments/application/commands/verify-otp/verify-otp.command.js';
import { VerifyOtpHandler } from '../dist/apps/banking/src/payments/application/commands/verify-otp/verify-otp.handler.js';

const expiresAt = new Date('2026-01-01T00:00:00.000Z');
const now = new Date(expiresAt.getTime() - 1);
const tuition = { obligationId: 'obligation', amountVnd: '9007199254740993', version: '1' };

function pendingPayment(attempts = 0) {
  return Payment.reconstitute({ id: 'payment', status: 'PENDING_OTP', failureCode: null, tuition,
    challenge: { id: 'challenge', status: 'ACTIVE', failedAttempts: attempts, expiresAt } });
}

test('OTP expires at the exact boundary and locks on the configured final attempt', () => {
  assert.equal(evaluateOtp({ now: expiresAt, expiresAt, matches: true, failedAttempts: 0, attemptLimit: 5 }), 'EXPIRED');
  assert.equal(evaluateOtp({ now, expiresAt, matches: false, failedAttempts: 4, attemptLimit: 5 }), 'LOCKED');
});

test('Payment owns OTP consumption and prevents a second authorization', () => {
  const payment = pendingPayment();
  assert.deepEqual(payment.verifyOtp(now, true, 5), { kind: 'AUTHORIZED' });
  assert.deepEqual(payment.verificationState(), {
    id: 'payment', status: 'PROCESSING', failureCode: null,
    challenge: { id: 'challenge', status: 'CONSUMED', failedAttempts: 0 },
  });
  assert.deepEqual(payment.verifyOtp(now, true, 5),
    { kind: 'REJECTED', error: 'PAYMENT_ALREADY_FINALIZED', changed: false });
});

test('Payment owns rejection, expiry and lockout transitions', () => {
  const expired = pendingPayment();
  assert.deepEqual(expired.verifyOtp(expiresAt, true, 5), { kind: 'REJECTED', error: 'OTP_EXPIRED', changed: true });
  assert.equal(expired.verificationState().challenge.status, 'EXPIRED');
  assert.equal(expired.verificationState().status, 'EXPIRED');

  const payment = pendingPayment(3);
  assert.deepEqual(payment.verifyOtp(now, false, 5), { kind: 'REJECTED', error: 'OTP_INVALID', changed: true });
  assert.equal(payment.verificationState().challenge.failedAttempts, 4);
  assert.deepEqual(payment.verifyOtp(now, false, 5), { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: true });
  assert.deepEqual(payment.verificationState(), {
    id: 'payment', status: 'FAILED', failureCode: 'OTP_ATTEMPTS_EXCEEDED',
    challenge: { id: 'challenge', status: 'LOCKED', failedAttempts: 5 },
  });
  assert.deepEqual(payment.verifyOtp(now, true, 5), { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: false });
});

test('Payment revalidates against the exact authorized obligation, amount and version', () => {
  const payment = pendingPayment();
  assert.throws(() => payment.revalidateTuition(null), /Only an authorized payment/);
  payment.verifyOtp(now, true, 5);
  const open = { ...tuition, status: 'OPEN' };
  assert.equal(payment.revalidateTuition(open), 'ELIGIBLE');
  assert.equal(payment.revalidateTuition(null), 'INVOICE_NOT_FOUND');
  assert.equal(payment.revalidateTuition({ ...open, status: 'PAID' }), 'INVOICE_ALREADY_PAID');
  for (const change of [{ obligationId: 'other' }, { version: '2' }, { amountVnd: '9007199254740992' }]) {
    assert.equal(payment.revalidateTuition({ ...open, ...change }), 'OBLIGATION_CHANGED');
  }
});

test('VerifyOtpHandler uses one transaction context and replays without reloading the aggregate', async () => {
  const command = new VerifyOtpCommand({ payerId: 'payer', key: 'key', paymentId: 'payment', otp: '123456' });
  const payment = pendingPayment();
  const effects = [];
  let result;
  const handler = new VerifyOtpHandler({
    execute: async (payerId, work) => {
      assert.equal(payerId, 'payer');
      return work({
        findReplay: async () => result ?? null,
        payments: {
          load: async () => { effects.push('load'); return { payment, matches: true }; },
          save: async aggregate => { assert.equal(aggregate.verificationState().status, 'PROCESSING'); effects.push('save'); },
        },
        now: async () => now,
        enqueueRevalidation: async () => { effects.push('enqueue'); },
        saveResult: async (input, outcome) => { assert.equal(input, command); result = outcome; effects.push('record'); },
      });
    },
  }, 5);
  const expected = { paymentId: 'payment', status: 'PROCESSING' };
  assert.deepEqual(await handler.execute(command), expected);
  assert.deepEqual(await handler.execute(command), expected);
  assert.deepEqual(effects, ['load', 'save', 'enqueue', 'record']);
});
