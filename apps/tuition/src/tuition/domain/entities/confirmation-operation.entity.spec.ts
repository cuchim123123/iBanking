import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { ConfirmationOperation } from './confirmation-operation.entity';
import { TuitionObligation } from './tuition-obligation.entity';

describe('ConfirmationOperation Aggregate Root', () => {
  const obligationId = 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const bankId = 'BANK_TDTU';
  const fingerprint = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const now = new Date('2026-12-06T00:00:00Z');
  const acceptUntil = new Date('2026-12-06T00:15:00Z');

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
      const outcome = op.decide(obligation, now, () => 'settle-2');

      expect(outcome.kind).toBe('ALREADY_TERMINAL');
      expect(outcome.result.outcome).toBe('ACCEPTED');
      expect(obligation.status).toBe('OPEN'); // Unchanged
    });

    it('closes operation when current time is past acceptUntil window', () => {
      const pastDeadline = new Date(now.getTime() - 1000);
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
      const outcome = op.decide(obligation, now, () => 'settle-1');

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

      const outcome = op.decide(null, now, () => 'settle-1');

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

      const outcome = op.decide(alreadyPaidObligation, now, () => 'settle-1');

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
      const outcome = op.decide(obligation, now, () => 'settle-1');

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
      const outcome = op.decide(obligation, now, () => 'settle-1');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'REJECTED',
        code: 'OBLIGATION_CHANGED',
      });
      expect(obligation.status).toBe('OPEN');
    });

    it('accepts payment and records settlementId when all conditions match without mutating sibling aggregate', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      });

      const obligation = createOpenObligation();
      const outcome = op.decide(obligation, now, () => 'settle-xyz-123');

      expect(outcome.kind).toBe('DECIDED');
      expect(outcome.result).toEqual({
        outcome: 'ACCEPTED',
        settlementId: 'settle-xyz-123',
      });
      expect(op.isTerminal).toBe(true);
      expect(op.result?.outcome).toBe('ACCEPTED');
      expect(obligation.status).toBe('OPEN');
    });
  });

  describe('admit, assessSubmission, and closeElapsed domain policies', () => {
    it('rejects the wrong obligation even when amount and version match', () => {
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil,
        requestEnvelope: sampleEnvelope,
      });
      const unrelated = TuitionObligation.create({
        id: 'unrelated-obligation',
        studentId: '21120001',
        amount: sampleEnvelope.amountVnd,
        version: sampleEnvelope.expectedVersion,
      });

      expect(op.decide(unrelated, now, () => 'unexpected')).toEqual({
        kind: 'DECIDED',
        result: { outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' },
      });
      expect(unrelated.isPayable()).toBe(true);
    });

    it('cannot extend a pinned deadline by mutating the source Date or request', () => {
      const sourceDeadline = new Date(acceptUntil);
      const requestEnvelope = { ...sampleEnvelope };
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil: sourceDeadline,
        requestEnvelope,
      });
      sourceDeadline.setTime(sourceDeadline.getTime() + 1_000);
      requestEnvelope.acceptUntil = sourceDeadline.toISOString();
      op.acceptUntil.setTime(sourceDeadline.getTime());

      expect(op.decide(createOpenObligation(), acceptUntil, () => 'unexpected')).toEqual({
        kind: 'DECIDED',
        result: { outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' },
      });
    });

    it('admits a valid pending operation within the configured University window', () => {
      const now = new Date('2026-11-15T08:00:00.000Z');
      const admission = ConfirmationOperation.admit({
        bankId,
        paymentId,
        fingerprint,
        requestEnvelope: {
          ...sampleEnvelope,
          acceptUntil: '2026-11-15T08:10:00.000Z',
        },
        now,
        maxWindowSeconds: 930,
        close: false,
      });

      expect(admission.kind).not.toBe('REJECTED');
      if (admission.kind === 'REJECTED') {
        throw new Error(`Expected admitted operation, got ${admission.error}`);
      }
      expect(admission.operation.bankId).toBe(bankId);
      expect(admission.operation.paymentId).toBe(paymentId);
      expect(admission.operation.isTerminal).toBe(false);
    });

    it('rejects admission with INVALID_WINDOW when acceptUntil exceeds maxWindowSeconds', () => {
      const now = new Date('2026-11-15T08:00:00.000Z');
      const admission = ConfirmationOperation.admit({
        bankId,
        paymentId,
        fingerprint,
        requestEnvelope: {
          ...sampleEnvelope,
          acceptUntil: '2026-11-15T09:00:00.000Z',
        },
        now,
        maxWindowSeconds: 930,
        close: false,
      });

      expect(admission).toEqual({ kind: 'REJECTED', error: 'INVALID_WINDOW' });
    });

    it('rejects closing submission with TOO_EARLY before acceptUntil and closes once elapsed', () => {
      const deadline = new Date('2026-11-15T08:10:00.000Z');
      const op = ConfirmationOperation.start({
        bankId,
        paymentId,
        fingerprint,
        acceptUntil: deadline,
        requestEnvelope: { ...sampleEnvelope, acceptUntil: deadline.toISOString() },
      });

      expect(
        ConfirmationOperation.admit({
          bankId,
          paymentId,
          fingerprint,
          requestEnvelope: { ...sampleEnvelope, acceptUntil: deadline.toISOString() },
          now: new Date('2026-11-15T08:05:00.000Z'),
          maxWindowSeconds: 930,
          close: true,
        }),
      ).toEqual({ kind: 'REJECTED', error: 'TOO_EARLY' });

      expect(
        op.assessSubmission('0'.repeat(64), new Date('2026-11-15T08:05:00.000Z'), false).kind,
      ).toBe('IDEMPOTENCY_CONFLICT');
      expect(
        op.assessSubmission(fingerprint, new Date('2026-11-15T08:05:00.000Z'), true).kind,
      ).toBe('TOO_EARLY');
      expect(op.assessSubmission(fingerprint, deadline, true).kind).toBe('WINDOW_ELAPSED');

      const closed = op.closeElapsed(deadline);
      expect(closed).toEqual({
        outcome: 'CLOSED',
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
      });
      expect(op.isTerminal).toBe(true);
    });

    it('rejects zero-value settlement envelopes', () => {
      expect(() =>
        ConfirmationOperation.start({
          bankId,
          paymentId,
          fingerprint,
          acceptUntil,
          requestEnvelope: { ...sampleEnvelope, amountVnd: '0' },
        }),
      ).toThrow(DomainInvariantViolation);
    });
  });
});
