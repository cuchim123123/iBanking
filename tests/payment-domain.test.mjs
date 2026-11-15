import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Payment } from '../dist/apps/banking/src/payments/domain/payment.js';
import { PaymentInitiation } from '../dist/apps/banking/src/payments/domain/payment-initiation.js';
import { FinalizePaymentCommand } from '../dist/apps/banking/src/payments/application/commands/finalize-payment/finalize-payment.command.js';
import { FinalizePaymentHandler } from '../dist/apps/banking/src/payments/application/commands/finalize-payment/finalize-payment.handler.js';

const tuition = { obligationId: 'obligation', version: '1', amountVnd: '9007199254740993' };
const deadline = new Date('2026-01-01T00:00:00.000Z');
const evidence = { outcome: 'ACCEPTED', bankId: 'bank', paymentId: 'payment', settlementId: 'settlement',
  requestFingerprint: 'fingerprint', recordedAt: '2025-12-31T23:59:59.000Z' };

function payment(status, dispatch) {
  return Payment.reconstitute({ id: 'payment', status, failureCode: null, challenge: null, tuition, dispatch });
}

test('Payment owns hold placement and maps reservation conflicts to terminal failure', () => {
  const authorized = payment('PROCESSING');
  assert.deepEqual(authorized.placeHold(deadline), {
    obligationId: 'obligation', expectedVersion: '1', amountVnd: tuition.amountVnd, currency: 'VND',
    acceptUntil: deadline.toISOString(),
  });
  assert.equal(authorized.status, 'AWAITING_UNIVERSITY');
  assert.throws(() => authorized.placeHold(deadline), /Only an authorized payment/);
  for (const [conflict, code] of [['GUARD_OCCUPIED', 'OBLIGATION_IN_PROGRESS'], ['BALANCE_UNAVAILABLE', 'INSUFFICIENT_FUNDS']]) {
    const rejected = payment('PROCESSING');
    assert.equal(rejected.declineHold(conflict), code);
    assert.equal(rejected.status, 'FAILED');
  }
});

test('Payment accepts one matching outcome, checks coverage and rejects contradictory replay', () => {
  const dispatch = { permitted: true, fingerprint: evidence.requestFingerprint, terminal: null };
  const held = payment('AWAITING_UNIVERSITY', dispatch);
  assert.equal(payment('AWAITING_UNIVERSITY', { ...dispatch, permitted: false })
    .assessUniversityOutcome(evidence), 'DISPATCH_NOT_PERMITTED');
  assert.equal(held.assessUniversityOutcome({ ...evidence, requestFingerprint: 'other' }), 'FINGERPRINT_MISMATCH');
  assert.equal(held.assessUniversityOutcome({ ...evidence, paymentId: 'other' }), 'IDENTITY_MISMATCH');
  assert.equal(held.settle(evidence, '9007199254740992'), 'HOLD_MISMATCH');
  assert.equal(held.status, 'AWAITING_UNIVERSITY');
  assert.deepEqual(held.settle(evidence, tuition.amountVnd), {
    kind: 'CAPTURE', holdStatus: 'CAPTURED', paymentStatus: 'SUCCEEDED', failureCode: null,
  });
  assert.equal(held.assessUniversityOutcome({ ...evidence }), 'REPLAY');
  assert.equal(held.assessUniversityOutcome({ ...evidence, settlementId: 'other' }), 'TERMINAL_MISMATCH');
  assert.throws(() => held.settle(evidence, tuition.amountVnd), /cannot settle/);
});

test('Payment releases a covered hold on definitive University closure', () => {
  const held = payment('AWAITING_UNIVERSITY', { permitted: true, fingerprint: evidence.requestFingerprint, terminal: null });
  const { settlementId, ...identity } = evidence;
  assert.ok(settlementId);
  const closed = { ...identity, outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' };
  assert.deepEqual(held.settle(closed, tuition.amountVnd), {
    kind: 'RELEASE', holdStatus: 'RELEASED', paymentStatus: 'FAILED', failureCode: closed.code,
  });
  assert.equal(held.assessUniversityOutcome(closed), 'REPLAY');
});

test('Initiation checks the selected obligation, terms and exact integer funds', () => {
  const initiation = new PaymentInitiation('obligation', 'terms');
  assert.equal(initiation.acceptsTerms('terms'), true);
  assert.equal(initiation.acceptsTerms('different'), false);
  assert.equal(initiation.checkTuition({ ...tuition, status: 'OPEN' }), null);
  assert.equal(initiation.checkTuition({ ...tuition, obligationId: 'other', status: 'PAID' }), 'INVOICE_NOT_FOUND');
  assert.equal(initiation.checkTuition({ ...tuition, status: 'PAID' }), 'INVOICE_ALREADY_PAID');
  assert.equal(PaymentInitiation.canAfford('9007199254740992', tuition.amountVnd), false);
  assert.equal(PaymentInitiation.issuanceLimitReached(3, 3), true);
});

test('Finalization persists the aggregate transition once and records a matching callback replay', async () => {
  const held = payment('AWAITING_UNIVERSITY', { permitted: true, fingerprint: evidence.requestFingerprint, terminal: null });
  const effects = [];
  const handler = new FinalizePaymentHandler({
    finalize: async (result, origin, work) => {
      assert.equal(result, evidence);
      return work({
        loadPayment: async () => held,
        recordCallback: async id => { effects.push(id); return true; },
        activeHoldAmount: async () => tuition.amountVnd,
        persist: async transition => { effects.push(transition.kind); return true; },
        completeResolve: async () => effects.push(origin.source),
        quarantine: async reason => assert.fail(reason),
      });
    },
  }, 'bank');
  assert.equal(await handler.execute(new FinalizePaymentCommand(evidence, { source: 'INQUIRY', expectedPaymentId: 'payment' })), true);
  assert.equal(await handler.execute(new FinalizePaymentCommand(evidence, { source: 'INQUIRY', expectedPaymentId: 'PAYMENT' })), true);
  assert.equal(await handler.execute(new FinalizePaymentCommand(evidence, { source: 'CALLBACK', eventId: 'event' })), true);
  assert.deepEqual(effects, ['CAPTURE', 'INQUIRY', 'INQUIRY', 'event', 'CALLBACK']);
});
