import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from './domain-error';
import { ConfirmationOperation } from './confirmation-operation';
import { TuitionObligation } from './tuition-obligation';

describe('ConfirmationOperation Aggregate Root', () => {
  const obligationId = 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const bankId = 'BANK_TDTU';
  const fingerprint = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const acceptUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 mins in future

  const sampleEnvelope = {
    obligationId,
    expectedVersion: 'v1',
    amountVnd: '12000000',
    currency: 'VND' as const,
    acceptUntil: acceptUntil.toISOString(),
  };

  const createOpenObligation = () =>
    TuitionObligation.create({
      id: obligationId,
      studentId: '21120001',
      amount: '12000000',
      version: 'v1',
      status: 'OPEN',
    });

  it('instantiates and reconstitutes properly', () => {
    const op = ConfirmationOperation.start({
      bankId,
      paymentId,
      fingerprint,
      acceptUntil,
      requestEnvelope: sampleEnvelope,
    });

    expect(op.bankId).toBe(bankId);
    expect(op.paymentId).toBe(paymentId);
    expect(op.fingerprint).toBe(fingerprint);
    expect(op.isTerminal).toBe(false);
    expect(op.result).toBeNull();
  });

  it('rejects invalid inputs with DomainInvariantViolation', () => {
    expect(() =>
      ConfirmationOperation.start({
        bankId: '',
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      }),
    ).toThrow(DomainInvariantViolation);

    expect(() =>
      ConfirmationOperation.start({
        bankId,
        paymentId: '   ',
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      }),
    ).toThrow(DomainInvariantViolation);

    expect(() =>
      ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint: '',
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      }),
    ).toThrow(DomainInvariantViolation);
  });

  describe('decide delegation ("Tell, Don\'t Ask")', () => {
    it('returns ALREADY_TERMINAL if operation was already decided', () => {
      const op = ConfirmationOperation.reconstitute({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
        result: { outcome: 'ACCEPTED', settlementId: 'settle-1' },
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, new Date(), () => 'settle-2');

      expect(outcome.kind).toBe('ALREADY_TERMINAL');
      expect(outcome.result.outcome).toBe('ACCEPTED');
      expect(obligation.status).toBe('OPEN'); // Unchanged
    });

    it('closes operation when current time is past acceptUntil window', () => {
      const pastDeadline = new Date(Date.now() - 1000);
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil: pastDeadline,
        requestEnvelope: {
          ...sampleEnvelope,
          acceptUntil: pastDeadline.toISOString(),
        },
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, new Date(), () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'CLOSED',
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
      });
      expect(op.isTerminal).toBe(true);
      expect(obligation.status).toBe('OPEN'); // Not marked paid
    });

    it('rejects with OBLIGATION_NOT_FOUND when obligation does not exist', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      });

      const outcome = op.decide(null, new Date(), () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'REJECTED',
        code: 'OBLIGATION_NOT_FOUND',
      });
      expect(op.isTerminal).toBe(true);
    });

    it('rejects with ALREADY_PAID when obligation is already paid (INV-002)', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      });

      const alreadyPaidObligation = TuitionObligation.reconstitute({
        id: obligationId,
        studentId: '21120001',
        amount: '12000000',
        version: 'v1',
        status: 'PAID',
      });

      const outcome = op.decide(alreadyPaidObligation, new Date(), () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      });
      expect(op.isTerminal).toBe(true);
    });

    it('rejects with OBLIGATION_CHANGED when version does not match', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: {
          ...sampleEnvelope,
          expectedVersion: 'v2', // Expected v2 but obligation is v1
        },
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, new Date(), () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'REJECTED',
        code: 'OBLIGATION_CHANGED',
      });
      expect(obligation.status).toBe('OPEN');
    });

    it('rejects with OBLIGATION_CHANGED when amount does not match', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: {
          ...sampleEnvelope,
          amountVnd: '15000000', // Expected 15M but obligation is 12M
        },
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, new Date(), () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'REJECTED',
        code: 'OBLIGATION_CHANGED',
      });
      expect(obligation.status).toBe('OPEN');
    });

    it('accepts payment, marks obligation PAID, and records settlementId when all conditions match', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, new Date(), () => 'settle-xyz-123');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'ACCEPTED',
        settlementId: 'settle-xyz-123',
      });
      expect(op.isTerminal).toBe(true);
      expect(op.result?.outcome).toBe('ACCEPTED');
      expect(obligation.status).toBe('PAID');
    });
  });
});
