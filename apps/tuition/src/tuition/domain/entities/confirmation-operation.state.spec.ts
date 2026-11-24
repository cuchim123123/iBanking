import { describe, expect, it } from 'vitest';
import { ConfirmationOperation } from './confirmation-operation.entity';
import { DomainInvariantViolation } from '../errors/domain-error';
import { TuitionObligation } from './tuition-obligation.entity';

describe('ConfirmationOperation State Pattern transitions', () => {
  const baseEnvelope = {
    obligationId: 'obl-1',
    expectedVersion: '1',
    amountVnd: '2500000',
    currency: 'VND' as const,
    acceptUntil: '2026-11-23T10:05:00.000Z',
  };

  it('transitions from QueuedConfirmationState to ACCEPTED TerminalConfirmationState and remains idempotent on replay', () => {
    const op = ConfirmationOperation.start({
      bankId: 'bank-a',
      paymentId: 'pay-state-1',
      fingerprint: 'fp-1',
      acceptUntil: baseEnvelope.acceptUntil,
      requestEnvelope: baseEnvelope,
    });
    const obligation = TuitionObligation.create({
      id: 'obl-1',
      studentId: 'SV1001',
      amount: '2500000',
      version: '1',
    });

    expect(op.isTerminal).toBe(false);
    expect(op.assessSubmission('fp-1', new Date('2026-11-23T10:01:00.000Z'), false).kind).toBe(
      'QUEUED',
    );
    expect(op.assessSubmission('fp-other', new Date('2026-11-23T10:01:00.000Z'), false).kind).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
    expect(() => op.closeElapsed(new Date('2026-11-23T10:02:00.000Z'))).toThrow(
      DomainInvariantViolation,
    );

    const outcome = op.decide(obligation, new Date('2026-11-23T10:02:00.000Z'), () => 'stl-1');
    expect(outcome).toEqual({
      kind: 'DECIDED',
      result: { outcome: 'ACCEPTED', settlementId: 'stl-1' },
    });
    expect(op.isTerminal).toBe(true);
    expect(obligation.status).toBe('OPEN');

    // Second decide / closeElapsed after terminal preserves ACCEPTED without re-mutating
    const replay = op.decide(obligation, new Date('2026-11-23T10:06:00.000Z'), () => 'stl-2');
    expect(replay).toEqual({
      kind: 'ALREADY_TERMINAL',
      result: { outcome: 'ACCEPTED', settlementId: 'stl-1' },
    });
    expect(op.closeElapsed(new Date('2026-11-23T10:06:00.000Z'))).toEqual({
      outcome: 'ACCEPTED',
      settlementId: 'stl-1',
    });
  });

  it('transitions from QueuedConfirmationState to CLOSED when acceptance window elapses', () => {
    const op = ConfirmationOperation.start({
      bankId: 'bank-a',
      paymentId: 'pay-state-2',
      fingerprint: 'fp-2',
      acceptUntil: baseEnvelope.acceptUntil,
      requestEnvelope: baseEnvelope,
    });

    const elapsedAssess = op.assessSubmission('fp-2', new Date('2026-11-23T10:05:00.000Z'), true);
    expect(elapsedAssess).toEqual({ kind: 'WINDOW_ELAPSED' });

    const closed = op.closeElapsed(new Date('2026-11-23T10:05:00.000Z'));
    expect(closed).toEqual({ outcome: 'CLOSED', code: 'ACCEPTANCE_WINDOW_ELAPSED' });
    expect(op.isTerminal).toBe(true);
  });
});
