import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { Money } from '../value-objects/money.vo';
import { Payment, type PaymentStatus, type UniversityEvidence } from './payment.entity';

describe('Payment Aggregate Root (Rich DDD)', () => {
  const tuitionFixture = {
    obligationId: '987fcdeb-51a2-43d7-9876-ba0987654321',
    studentId: 'STU001',
    amountVnd: '1500000',
    version: 'v1',
  };

  const deadline = new Date('2026-11-06T00:00:00.000Z');

  const evidenceFixture: UniversityEvidence = {
    outcome: 'ACCEPTED',
    bankId: 'bank-test',
    paymentId: 'pay-1234',
    settlementId: 'settle-9999',
    requestFingerprint: 'fingerprint-abc',
    recordedAt: '2026-11-05T21:00:00.000Z',
  };

  function createPayment(status: PaymentStatus = 'PROCESSING', dispatchPermitted = true) {
    return Payment.reconstitute({
      id: 'pay-1234',
      status,
      failureCode: null,
      tuition: tuitionFixture,
      challenge: {
        id: 'chal-1',
        expiresAt: new Date(Date.now() + 300_000),
        failedAttempts: 0,
        status: 'ACTIVE',
      },
      dispatch: {
        permitted: dispatchPermitted,
        fingerprint: 'fingerprint-abc',
        terminal: null,
      },
    });
  }

  describe('Instantiation & Encapsulation', () => {
    it('creates a fresh payment in PENDING_OTP status', () => {
      const payment = Payment.start('pay-new', tuitionFixture);
      expect(payment.id).toBe('pay-new');
      expect(payment.status).toBe('PENDING_OTP');
      expect(payment.obligationId).toBe(tuitionFixture.obligationId);
      expect(payment.amount.equals(Money.from('1500000'))).toBe(true);
      expect(payment.amountVnd).toBe('1500000');
    });

    it('reconstitutes Money Value Object internally', () => {
      const payment = createPayment('PROCESSING');
      expect(payment.amount instanceof Money).toBe(true);
      expect(payment.amount.amount).toBe(1500000n);
    });

    it('rejects zero-value tuition payments', () => {
      expect(() =>
        Payment.start('pay-zero', {
          obligationId: tuitionFixture.obligationId,
          amountVnd: '0',
          version: 'v1',
        }),
      ).toThrow(DomainInvariantViolation);
    });
  });

  describe('Tuition Revalidation', () => {
    it('approves matching obligation as ELIGIBLE', () => {
      const payment = createPayment('PROCESSING');
      const result = payment.revalidateTuition({
        obligationId: tuitionFixture.obligationId,
        amount: Money.from('1500000'),
        version: 'v1',
        status: 'OPEN',
      });
      expect(result).toBe('ELIGIBLE');
    });

    it('rejects already-paid tuition', () => {
      const payment = createPayment('PROCESSING');
      const result = payment.revalidateTuition({
        obligationId: tuitionFixture.obligationId,
        amount: Money.from('1500000'),
        version: 'v1',
        status: 'PAID',
      });
      expect(result).toBe('INVOICE_ALREADY_PAID');
    });

    it('detects obligation amount or version changes', () => {
      const payment = createPayment('PROCESSING');
      expect(
        payment.revalidateTuition({
          obligationId: tuitionFixture.obligationId,
          amount: Money.from('2000000'),
          version: 'v1',
          status: 'OPEN',
        }),
      ).toBe('OBLIGATION_CHANGED');

      expect(
        payment.revalidateTuition({
          obligationId: tuitionFixture.obligationId,
          amount: Money.from('1500000'),
          version: 'v2',
          status: 'OPEN',
        }),
      ).toBe('OBLIGATION_CHANGED');
    });

    it('throws if revalidating when payment is not in PROCESSING status', () => {
      const payment = createPayment('PENDING_OTP');
      expect(() =>
        payment.revalidateTuition({
          obligationId: tuitionFixture.obligationId,
          amount: Money.from('1500000'),
          version: 'v1',
          status: 'OPEN',
        }),
      ).toThrow(/Only an authorized payment/);
    });
  });

  describe('Hold Placement & Decline ("Tell, Don\'t Ask")', () => {
    it('places hold and transitions status to AWAITING_UNIVERSITY', () => {
      const payment = createPayment('PROCESSING');
      const hold = payment.placeHold(deadline);

      expect(payment.status).toBe('AWAITING_UNIVERSITY');
      expect(hold.obligationId).toBe(tuitionFixture.obligationId);
      expect(hold.amountVnd).toBe('1500000');
      expect(hold.acceptUntil).toBe(deadline.toISOString());
    });

    it('declines hold on GUARD_OCCUPIED', () => {
      const payment = createPayment('PROCESSING');
      const code = payment.declineHold('GUARD_OCCUPIED');

      expect(code).toBe('OBLIGATION_IN_PROGRESS');
      expect(payment.status).toBe('FAILED');
      expect(payment.failureCode).toBe('OBLIGATION_IN_PROGRESS');
    });

    it('declines hold on BALANCE_UNAVAILABLE', () => {
      const payment = createPayment('PROCESSING');
      const code = payment.declineHold('BALANCE_UNAVAILABLE');

      expect(code).toBe('INSUFFICIENT_FUNDS');
      expect(payment.status).toBe('FAILED');
      expect(payment.failureCode).toBe('INSUFFICIENT_FUNDS');
    });
  });

  describe('Settlement Evaluation & Transitions', () => {
    it('captures hold on matching ACCEPTED outcome', () => {
      const payment = createPayment('AWAITING_UNIVERSITY');
      const transition = payment.settle(evidenceFixture, Money.from('1500000'));

      expect(transition).toEqual({
        kind: 'CAPTURE',
        holdStatus: 'CAPTURED',
        paymentStatus: 'SUCCEEDED',
        failureCode: null,
      });
      expect(payment.status).toBe('SUCCEEDED');
      expect(payment.failureCode).toBeNull();
    });

    it('releases hold on definitive CLOSED outcome', () => {
      const payment = createPayment('AWAITING_UNIVERSITY');
      const closedEvidence: UniversityEvidence = {
        outcome: 'CLOSED',
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
        bankId: 'bank-test',
        paymentId: 'pay-1234',
        requestFingerprint: 'fingerprint-abc',
        recordedAt: '2026-11-05T21:00:00.000Z',
      };

      const transition = payment.settle(closedEvidence, Money.from('1500000'));

      expect(transition).toEqual({
        kind: 'RELEASE',
        holdStatus: 'RELEASED',
        paymentStatus: 'FAILED',
        failureCode: 'ACCEPTANCE_WINDOW_ELAPSED',
      });
      expect(payment.status).toBe('FAILED');
      expect(payment.failureCode).toBe('ACCEPTANCE_WINDOW_ELAPSED');
    });

    it('rejects settlement on HOLD_MISMATCH', () => {
      const payment = createPayment('AWAITING_UNIVERSITY');
      const transition = payment.settle(evidenceFixture, Money.from('999999'));

      expect(transition).toBe('HOLD_MISMATCH');
      expect(payment.status).toBe('AWAITING_UNIVERSITY'); // unchanged
    });

    it('detects idempotent REPLAY after settlement', () => {
      const payment = createPayment('AWAITING_UNIVERSITY');
      payment.settle(evidenceFixture, Money.from('1500000'));

      expect(payment.assessUniversityOutcome(evidenceFixture)).toBe('REPLAY');
    });

    it('detects TERMINAL_MISMATCH on contradictory terminal evidence', () => {
      const payment = createPayment('AWAITING_UNIVERSITY');
      payment.settle(evidenceFixture, Money.from('1500000'));

      const conflictingEvidence: UniversityEvidence = {
        ...evidenceFixture,
        settlementId: 'different-settlement-id',
      };

      expect(payment.assessUniversityOutcome(conflictingEvidence)).toBe('TERMINAL_MISMATCH');
    });
  });

  describe('OTP Verification Transitions', () => {
    it('authorizes payment on valid OTP code', () => {
      const payment = createPayment('PENDING_OTP');
      const now = new Date();
      const decision = payment.verifyOtp(now, true, 3);

      expect(decision.kind).toBe('AUTHORIZED');
      expect(payment.status).toBe('PROCESSING');
    });

    it('rejects on expired OTP', () => {
      const payment = Payment.reconstitute({
        id: 'pay-1234',
        status: 'PENDING_OTP',
        failureCode: null,
        tuition: tuitionFixture,
        challenge: {
          id: 'chal-1',
          expiresAt: new Date(Date.now() - 1000), // expired
          failedAttempts: 0,
          status: 'ACTIVE',
        },
      });

      const decision = payment.verifyOtp(new Date(), true, 3);
      expect(decision).toEqual({ kind: 'REJECTED', error: 'OTP_EXPIRED', changed: true });
      expect(payment.status).toBe('EXPIRED');
    });

    it('locks and fails payment when attempt limit is reached', () => {
      const payment = Payment.reconstitute({
        id: 'pay-1234',
        status: 'PENDING_OTP',
        failureCode: null,
        tuition: tuitionFixture,
        challenge: {
          id: 'chal-1',
          expiresAt: new Date(Date.now() + 300_000),
          failedAttempts: 2, // 3rd attempt will lock
          status: 'ACTIVE',
        },
      });

      const decision = payment.verifyOtp(new Date(), false, 3);
      expect(decision).toEqual({
        kind: 'REJECTED',
        error: 'OTP_ATTEMPTS_EXCEEDED',
        changed: true,
      });
      expect(payment.status).toBe('FAILED');
      expect(payment.failureCode).toBe('OTP_ATTEMPTS_EXCEEDED');
    });
  });
});
