import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation, Payment } from './payment.entity';
import { PaymentSaga } from './payment-saga.entity';

describe('Payment Aggregate Root', () => {
  it('creates a new payment in PENDING_OTP status and allows valid transitions', () => {
    const payment = Payment.create({
      id: 'pay-1',
      payerId: 'cust-1',
      accountId: 'acc-1',
      obligationId: 'ob-1',
      obligationVersion: 'v1',
      amountVnd: 2_500_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'payer@example.com',
    });

    expect(payment.status).toBe('PENDING_OTP');
    expect(payment.amountVnd).toBe(2_500_000n);

    payment.markProcessing();
    expect(payment.status).toBe('PROCESSING');

    payment.placeHold(new Date(Date.now() + 900_000), { amount: '2500000' }, 'fp-123');
    expect(payment.status).toBe('AWAITING_UNIVERSITY');
    expect(payment.requestFingerprint).toBe('fp-123');

    payment.markSucceeded({ outcome: 'ACCEPTED', settlementId: 'set-1' });
    expect(payment.status).toBe('SUCCEEDED');

    expect(() => payment.markFailed('ERROR')).toThrow(DomainInvariantViolation);
  });

  it('correctly revalidates tuition and identifies matching vs changed obligations', () => {
    const payment = Payment.create({
      id: 'pay-1',
      payerId: 'cust-1',
      accountId: 'acc-1',
      obligationId: 'ob-1',
      obligationVersion: 'v1',
      amountVnd: 2_500_000n,
      termsVersion: '2026-v1',
      recipientEmail: 'payer@example.com',
    });
    payment.markProcessing();

    expect(payment.revalidateTuition(null)).toBe('INVOICE_NOT_FOUND');

    expect(
      payment.revalidateTuition({
        obligationId: 'ob-1',
        amountVnd: 2_500_000n,
        version: 'v1',
        status: 'PAID',
      }),
    ).toBe('INVOICE_ALREADY_PAID');

    expect(
      payment.revalidateTuition({
        obligationId: 'ob-1',
        amountVnd: 3_000_000n,
        version: 'v1',
        status: 'OPEN',
      }),
    ).toBe('OBLIGATION_CHANGED');

    expect(
      payment.revalidateTuition({
        obligationId: 'ob-1',
        amountVnd: 2_500_000n,
        version: 'v1',
        status: 'OPEN',
      }),
    ).toBe('ELIGIBLE');
  });
});

describe('PaymentSaga Aggregate Root & Durable State Machine', () => {
  it('acquires and releases lease with token and timeout', () => {
    const saga = PaymentSaga.create({
      id: 'pay-1',
      payload: { obligationId: 'ob-1', amountVnd: '2500000' },
    });

    expect(saga.status).toBe('RUNNING');
    expect(saga.currentStep).toBe('REVALIDATE');
    expect(saga.claimToken).toBeNull();

    saga.acquireLease('token-1', 10_000);
    expect(saga.claimToken).toBe('token-1');
    expect(saga.leaseUntil).toBeInstanceOf(Date);
    expect(saga.attempts).toBe(1);

    expect(() => saga.acquireLease('token-2', 10_000)).toThrow(DomainInvariantViolation);

    saga.releaseLease();
    expect(saga.claimToken).toBeNull();
    expect(saga.leaseUntil).toBeNull();
  });

  it('transitions through normal forward recovery steps', () => {
    const saga = PaymentSaga.create({
      id: 'pay-1',
      payload: { obligationId: 'ob-1', amountVnd: '2500000' },
    });

    saga.transitionTo('DISPATCH_UNIVERSITY', { guardClaimed: true });
    expect(saga.currentStep).toBe('DISPATCH_UNIVERSITY');
    expect(saga.stepHistory.length).toBe(1);

    saga.transitionTo('AWAIT_UNIVERSITY', { dispatched: true });
    expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');

    saga.transitionTo('CAPTURE_ACCOUNT', { outcome: 'ACCEPTED' });
    expect(saga.currentStep).toBe('CAPTURE_ACCOUNT');

    saga.transitionTo('POST_LEDGER', { captured: true });
    expect(saga.currentStep).toBe('POST_LEDGER');

    // Forward recovery enforcement: Once in POST_LEDGER, compensation is strictly forbidden!
    expect(() => saga.markCompensating('network error')).toThrow(DomainInvariantViolation);

    saga.transitionTo('FINALIZATION', { journalId: 'j-1' });
    expect(saga.currentStep).toBe('FINALIZATION');

    saga.complete();
    expect(saga.status).toBe('COMPLETED');
  });

  it('compensates and releases hold when University reports rejection', () => {
    const saga = PaymentSaga.create({
      id: 'pay-1',
      payload: { obligationId: 'ob-1', amountVnd: '2500000' },
    });

    saga.transitionTo('DISPATCH_UNIVERSITY');
    saga.transitionTo('AWAIT_UNIVERSITY');

    // University reports REJECTED
    saga.markCompensating('University reported CLOSED');
    expect(saga.status).toBe('COMPENSATING');
    expect(saga.currentStep).toBe('COMPENSATE_RELEASE');

    saga.fail('COMPENSATED');
    expect(saga.status).toBe('FAILED');
  });
});
