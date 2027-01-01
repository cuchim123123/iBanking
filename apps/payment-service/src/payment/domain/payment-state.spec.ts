import {
  testAccountCapture,
  testCaptureJournal,
} from '../../../../../tests/support/university-evidence-fixture';
import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation, Payment } from './payment.entity';

describe('Payment State Pattern transitions & invariants', () => {
  const baseCreate = {
    createdAt: new Date('2026-11-23T10:00:00Z'),
    id: '11111111-1111-4111-8111-111111111111',
    payerId: '22222222-2222-4222-8222-222222222222',
    accountId: '33333333-3333-4333-8333-333333333333',
    obligationId: '44444444-4444-4444-8444-444444444444',
    obligationVersion: '1',
    studentId: 'SV123',
    amountVnd: 1_500_000n,
    termsVersion: '2026.1',
    recipientEmail: 'payer@example.test',
  };

  it('walks legal lifecycle PENDING_OTP -> PROCESSING -> AWAITING_UNIVERSITY -> SUCCEEDED and sets completedAt', () => {
    const payment = Payment.create(baseCreate);
    const deadline = new Date('2026-11-23T10:15:00.000Z');
    const completedAt = new Date('2026-11-23T10:02:00.000Z');

    expect(payment.isTerminal()).toBe(false);
    expect(() => payment.placeHold(deadline, {}, 'fp-1')).toThrow(DomainInvariantViolation);

    payment.markProcessing();
    expect(payment.status).toBe('PROCESSING');
    expect(payment.version).toBe(2);

    const check = payment.revalidateTuition({
      obligationId: baseCreate.obligationId,
      amountVnd: '1500000',
      version: '1',
      status: 'OPEN',
    });
    expect(check).toBe('ELIGIBLE');

    payment.placeHold(
      deadline,
      {
        obligationId: baseCreate.obligationId,
        amountVnd: '1500000',
        expectedVersion: '1',
        currency: 'VND',
        acceptUntil: deadline.toISOString(),
      },
      'fp-1',
    );
    expect(payment.status).toBe('AWAITING_UNIVERSITY');

    expect(
      payment.recordUniversityEvidence(
        {
          outcome: 'ACCEPTED',
          settlementId: 'settle-1',
          bankId: 'bank',
          paymentId: payment.id,
          requestFingerprint: 'fp-1',
          recordedAt: completedAt.toISOString(),
        },
        'bank',
        true,
      ),
    ).toBe('APPLIED');
    expect(payment.status).toBe('PROCESSING');
    expect(() =>
      payment.placeHold(deadline, { obligationId: baseCreate.obligationId }, 'fp-1'),
    ).toThrow(DomainInvariantViolation);

    expect(() =>
      payment.completeFromParticipantEvidence(
        null,
        testCaptureJournal(payment),
        'bank',
        completedAt,
      ),
    ).toThrow();
    payment.completeFromParticipantEvidence(
      testAccountCapture(payment),
      testCaptureJournal(payment),
      'bank',
      completedAt,
    );
    expect(payment.status).toBe('SUCCEEDED');
    expect(payment.isTerminal()).toBe(true);
    expect(payment.completedAt?.toISOString()).toBe(completedAt.toISOString());
    expect(() => payment.markFailed('LATE_FAILURE', new Date('2026-11-23T10:00:00Z'))).toThrow(
      DomainInvariantViolation,
    );
    expect(() => payment.markExpired(new Date('2026-11-23T10:00:00Z'))).toThrow(
      DomainInvariantViolation,
    );
  });

  it('prevents FAILED -> FAILED overwrite and EXPIRED -> FAILED corruption', () => {
    const failedPayment = Payment.create(baseCreate);
    failedPayment.markProcessing();
    const firstFailAt = new Date('2026-11-23T10:01:00.000Z');
    failedPayment.markFailed('OTP_ATTEMPTS_EXCEEDED', firstFailAt);
    expect(failedPayment.status).toBe('FAILED');
    expect(failedPayment.completedAt?.toISOString()).toBe(firstFailAt.toISOString());

    expect(() =>
      failedPayment.markFailed('SECOND_FAILURE', new Date('2026-11-23T10:00:00Z')),
    ).toThrow(DomainInvariantViolation);
    expect(() =>
      failedPayment.completeFromParticipantEvidence(
        testAccountCapture(failedPayment),
        testCaptureJournal(failedPayment),
        'bank',
        firstFailAt,
      ),
    ).toThrow(DomainInvariantViolation);

    const expiredPayment = Payment.create(baseCreate);
    expiredPayment.markExpired(new Date('2026-11-23T10:06:00.000Z'));
    expect(expiredPayment.status).toBe('EXPIRED');
    expect(expiredPayment.isTerminal()).toBe(true);
    expect(() => expiredPayment.markProcessing()).toThrow(DomainInvariantViolation);
    expect(() => expiredPayment.markFailed('TIMEOUT', new Date('2026-11-23T10:00:00Z'))).toThrow(
      DomainInvariantViolation,
    );
  });
});
