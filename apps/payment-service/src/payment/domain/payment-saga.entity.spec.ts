import { describe, expect, it } from 'vitest';
import { PaymentSaga } from './payment-saga.entity';
import { DomainInvariantViolation } from './payment.entity';

describe('PaymentSaga Entity (Domain Invariants & State Machine)', () => {
  it('enforces normal forward lifecycle from REVALIDATE to COMPLETED', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-1',
      payload: { amountVnd: '1000000' },
      initialStep: 'REVALIDATE',
    });

    expect(saga.id).toBe('pay-saga-1');
    expect(saga.currentStep).toBe('REVALIDATE');
    expect(saga.status).toBe('RUNNING');

    saga.transitionTo('AWAITING_RESERVE_REPLY', { cmd: 'cmd-1' });
    expect(saga.currentStep).toBe('AWAITING_RESERVE_REPLY');

    saga.transitionTo('DISPATCH_UNIVERSITY', { reserved: true });
    expect(saga.currentStep).toBe('DISPATCH_UNIVERSITY');

    saga.transitionTo('AWAIT_UNIVERSITY', { queued: true });
    expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');

    saga.transitionTo('CAPTURE_ACCOUNT', { confirmed: true });
    expect(saga.currentStep).toBe('CAPTURE_ACCOUNT');

    saga.transitionTo('AWAITING_CAPTURE_REPLY', { cmd: 'cmd-2' });
    expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');

    saga.transitionTo('POST_LEDGER', { captured: true });
    expect(saga.currentStep).toBe('POST_LEDGER');

    saga.transitionTo('AWAITING_LEDGER_REPLY', { cmd: 'cmd-3' });
    expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');

    saga.transitionTo('FINALIZATION', { posted: true });
    expect(saga.currentStep).toBe('FINALIZATION');

    saga.complete();
    expect(saga.status).toBe('COMPLETED');
  });

  it('rejects illegal step transitions with DomainInvariantViolation', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-2',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    // Cannot jump directly from REVALIDATE to FINALIZATION
    expect(() => saga.transitionTo('FINALIZATION')).toThrow(DomainInvariantViolation);

    // Cannot jump directly to POST_LEDGER without university settlement and capture
    expect(() => saga.transitionTo('POST_LEDGER')).toThrow(DomainInvariantViolation);
  });

  it('strictly enforces Point-of-No-Return: compensation is forbidden after University settlement is accepted', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-3',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.transitionTo('DISPATCH_UNIVERSITY');
    saga.transitionTo('CAPTURE_ACCOUNT');

    // In CAPTURE_ACCOUNT: settlement was confirmed by University, funds must be captured, forward recovery only!
    expect(() => saga.markCompensating('TEST_REASON')).toThrow(DomainInvariantViolation);

    saga.transitionTo('AWAITING_CAPTURE_REPLY');
    expect(() => saga.markCompensating('TEST_REASON')).toThrow(DomainInvariantViolation);

    saga.transitionTo('POST_LEDGER');
    expect(() => saga.markCompensating('TEST_REASON')).toThrow(DomainInvariantViolation);

    saga.transitionTo('FINALIZATION');
    expect(() => saga.markCompensating('TEST_REASON')).toThrow(DomainInvariantViolation);
  });

  it('allows compensation before Point-of-No-Return when University declines settlement', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-4',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.transitionTo('DISPATCH_UNIVERSITY');
    saga.markCompensating('UNIVERSITY_DECLINED');

    expect(saga.status).toBe('COMPENSATING');
    expect(saga.currentStep).toBe('COMPENSATE_RELEASE');
    expect(saga.payload.reason).toBe('UNIVERSITY_DECLINED');

    saga.transitionTo('AWAITING_RELEASE_REPLY');
    expect(saga.currentStep).toBe('AWAITING_RELEASE_REPLY');

    saga.fail('UNIVERSITY_DECLINED');
    expect(saga.status).toBe('FAILED');
  });

  it('records dispatched commandId and correlates attempts', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-5',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.recordDispatchedCommand('cmd-uuid-1');
    expect(saga.lastCommandId).toBe('cmd-uuid-1');
    expect(saga.activeCommandId).toBe('cmd-uuid-1');
    expect(saga.payload.lastCommandId).toBe('cmd-uuid-1');

    saga.complete();
    expect(saga.status).toBe('COMPLETED');
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(saga.activeCommandId).toBeNull();
    expect(saga.commandDispatchedAt).toBeNull();
    expect(saga.payload.lastCommandId).toBeUndefined();
    expect(saga.payload.lastDispatchedAt).toBeUndefined();

    const compSaga = PaymentSaga.create({
      id: 'pay-saga-5b',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });
    compSaga.markCompensating('DECLINED');
    compSaga.transitionTo('AWAITING_RELEASE_REPLY');
    compSaga.recordDispatchedCommand('cmd-rel-1');
    expect(compSaga.activeCommandId).toBe('cmd-rel-1');
    compSaga.fail('DECLINED');
    expect(compSaga.status).toBe('FAILED');
    expect(compSaga.activeCommandId).toBeNull();
    expect(compSaga.commandDispatchedAt).toBeNull();
    expect(compSaga.payload.lastCommandId).toBeUndefined();
  });

  it('manages worker leases and enforces concurrency exclusivity', () => {
    const saga = PaymentSaga.create({
      id: 'pay-saga-6',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.acquireLease('worker-A', 5000);
    expect(saga.claimToken).toBe('worker-A');
    expect(saga.leaseUntil).toBeDefined();

    // Another worker cannot acquire active lease
    expect(() => saga.acquireLease('worker-B', 5000)).toThrow(DomainInvariantViolation);

    // Release lease
    saga.releaseLease();
    expect(saga.claimToken).toBeNull();
    expect(saga.leaseUntil).toBeNull();

    // Now worker-B can acquire
    saga.acquireLease('worker-B', 5000);
    expect(saga.claimToken).toBe('worker-B');
  });
});
