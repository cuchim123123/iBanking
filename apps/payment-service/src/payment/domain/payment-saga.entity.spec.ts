import { describe, expect, it } from 'vitest';
import { PaymentSaga } from './payment-saga.entity';
import { DomainInvariantViolation } from './payment.entity';

describe('PaymentSaga Entity (Domain Invariants & State Machine)', () => {
  const instant = '2026-11-23T10:00:00Z';
  it('requires the current worker token and version strictly before lease expiry', () => {
    const now = new Date(instant);
    const saga = PaymentSaga.create({ id: 'lease', now, payload: {} });
    expect(saga.ownsClaim(null, saga.version, now)).toBe(false);
    saga.acquireLease('claim', 1000, now);
    expect(saga.ownsClaim('claim', saga.version, now)).toBe(true);
    expect(saga.ownsClaim('other', saga.version, now)).toBe(false);
    expect(saga.ownsClaim('claim', saga.version - 1, now)).toBe(false);
    expect(saga.ownsClaim('claim', saga.version, new Date(now.getTime() + 1000))).toBe(false);
  });

  it('enforces normal forward lifecycle from REVALIDATE to COMPLETED', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-1',
      payload: { amountVnd: '1000000' },
      initialStep: 'REVALIDATE',
    });

    expect(saga.id).toBe('pay-saga-1');
    expect(saga.currentStep).toBe('REVALIDATE');
    expect(saga.status).toBe('RUNNING');

    saga.transitionTo('AWAITING_RESERVE_REPLY', { cmd: 'cmd-1' }, new Date(instant));
    expect(saga.currentStep).toBe('AWAITING_RESERVE_REPLY');

    saga.transitionTo('DISPATCH_UNIVERSITY', { reserved: true }, new Date(instant));
    expect(saga.currentStep).toBe('DISPATCH_UNIVERSITY');

    saga.transitionTo('AWAIT_UNIVERSITY', { queued: true }, new Date(instant));
    expect(saga.currentStep).toBe('AWAIT_UNIVERSITY');

    saga.transitionTo('CAPTURE_ACCOUNT', { confirmed: true }, new Date(instant));
    expect(saga.currentStep).toBe('CAPTURE_ACCOUNT');

    saga.transitionTo('AWAITING_CAPTURE_REPLY', { cmd: 'cmd-2' }, new Date(instant));
    expect(saga.currentStep).toBe('AWAITING_CAPTURE_REPLY');

    saga.transitionTo('POST_LEDGER', { captured: true }, new Date(instant));
    expect(saga.currentStep).toBe('POST_LEDGER');

    saga.transitionTo('AWAITING_LEDGER_REPLY', { cmd: 'cmd-3' }, new Date(instant));
    expect(saga.currentStep).toBe('AWAITING_LEDGER_REPLY');

    saga.transitionTo('FINALIZATION', { posted: true }, new Date(instant));
    expect(saga.currentStep).toBe('FINALIZATION');

    saga.complete(new Date(instant));
    expect(saga.status).toBe('COMPLETED');
  });

  it('rejects illegal step transitions with DomainInvariantViolation', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-2',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    // Cannot jump directly from REVALIDATE to FINALIZATION
    expect(() => saga.transitionTo('FINALIZATION', undefined, new Date(instant))).toThrow(
      DomainInvariantViolation,
    );

    // Cannot jump directly to POST_LEDGER without university settlement and capture
    expect(() => saga.transitionTo('POST_LEDGER', undefined, new Date(instant))).toThrow(
      DomainInvariantViolation,
    );
  });

  it('strictly enforces Point-of-No-Return: compensation is forbidden after University settlement is accepted', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-3',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.transitionTo('DISPATCH_UNIVERSITY', undefined, new Date(instant));
    saga.transitionTo('CAPTURE_ACCOUNT', undefined, new Date(instant));

    // In CAPTURE_ACCOUNT: settlement was confirmed by University, funds must be captured, forward recovery only!
    expect(() => saga.markCompensating('TEST_REASON', new Date(instant))).toThrow(
      DomainInvariantViolation,
    );

    saga.transitionTo('AWAITING_CAPTURE_REPLY', undefined, new Date(instant));
    expect(() => saga.markCompensating('TEST_REASON', new Date(instant))).toThrow(
      DomainInvariantViolation,
    );

    saga.transitionTo('POST_LEDGER', undefined, new Date(instant));
    expect(() => saga.markCompensating('TEST_REASON', new Date(instant))).toThrow(
      DomainInvariantViolation,
    );

    saga.transitionTo('FINALIZATION', undefined, new Date(instant));
    expect(() => saga.markCompensating('TEST_REASON', new Date(instant))).toThrow(
      DomainInvariantViolation,
    );
  });

  it('allows compensation before Point-of-No-Return when University declines settlement', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-4',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.transitionTo('DISPATCH_UNIVERSITY', undefined, new Date(instant));
    saga.markCompensating('UNIVERSITY_DECLINED', new Date(instant));

    expect(saga.status).toBe('COMPENSATING');
    expect(saga.currentStep).toBe('COMPENSATE_RELEASE');
    expect(saga.payload.reason).toBe('UNIVERSITY_DECLINED');

    saga.transitionTo('AWAITING_RELEASE_REPLY', undefined, new Date(instant));
    expect(saga.currentStep).toBe('AWAITING_RELEASE_REPLY');

    saga.fail('UNIVERSITY_DECLINED', new Date(instant));
    expect(saga.status).toBe('FAILED');
  });

  it('records dispatched commandId and correlates attempts', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-5',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.recordDispatchedCommand('cmd-uuid-1', new Date(instant));
    expect(saga.lastCommandId).toBe('cmd-uuid-1');
    expect(saga.activeCommandId).toBe('cmd-uuid-1');
    expect(saga.payload.lastCommandId).toBe('cmd-uuid-1');

    saga.complete(new Date(instant));
    expect(saga.status).toBe('COMPLETED');
    expect(saga.currentStep).toBe('FINALIZATION');
    expect(saga.activeCommandId).toBeNull();
    expect(saga.commandDispatchedAt).toBeNull();
    expect(saga.payload.lastCommandId).toBeUndefined();
    expect(saga.payload.lastDispatchedAt).toBeUndefined();

    const compSaga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-5b',
      payload: {},
      initialStep: 'DISPATCH_UNIVERSITY',
    });
    compSaga.markCompensating('DECLINED', new Date(instant));
    compSaga.transitionTo('AWAITING_RELEASE_REPLY', undefined, new Date(instant));
    compSaga.recordDispatchedCommand('cmd-rel-1', new Date(instant));
    expect(compSaga.activeCommandId).toBe('cmd-rel-1');
    compSaga.fail('DECLINED', new Date(instant));
    expect(compSaga.status).toBe('FAILED');
    expect(compSaga.activeCommandId).toBeNull();
    expect(compSaga.commandDispatchedAt).toBeNull();
    expect(compSaga.payload.lastCommandId).toBeUndefined();
  });

  it('manages worker leases and enforces concurrency exclusivity', () => {
    const saga = PaymentSaga.create({
      now: new Date(instant),
      id: 'pay-saga-6',
      payload: {},
      initialStep: 'REVALIDATE',
    });

    saga.acquireLease('worker-A', 5000, new Date(instant));
    expect(saga.claimToken).toBe('worker-A');
    expect(saga.leaseUntil).toBeDefined();

    // Another worker cannot acquire active lease
    expect(() => saga.acquireLease('worker-B', 5000, new Date(instant))).toThrow(
      DomainInvariantViolation,
    );

    // Release lease
    saga.releaseLease(new Date(instant));
    expect(saga.claimToken).toBeNull();
    expect(saga.leaseUntil).toBeNull();

    // Now worker-B can acquire
    saga.acquireLease('worker-B', 5000, new Date(instant));
    expect(saga.claimToken).toBe('worker-B');
  });
});
