import { describe, expect, it, vi } from 'vitest';
import type { Submission } from '@ibanking/contracts/settlement';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import { ConfirmationOperation } from '../../../domain/confirmation-operation';
import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import { CloseConfirmationCommand } from './close-confirmation.command';
import { CloseConfirmationHandler } from './close-confirmation.handler';

describe('CloseConfirmationHandler', () => {
  const bankId = 'BANK_TDTU';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const deadline = new Date('2026-11-15T08:10:00.000Z');
  const submission: Submission = {
    obligationId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    expectedVersion: 'v1',
    amountVnd: '12000000',
    currency: 'VND',
    acceptUntil: deadline.toISOString(),
  };

  it('rejects closure with TOO_EARLY before the acceptance deadline', async () => {
    const operation = ConfirmationOperation.start({
      bankId,
      paymentId,
      fingerprint: submissionFingerprint(bankId, paymentId, submission),
      acceptUntil: deadline,
      requestEnvelope: submission,
    });

    const finish = vi.fn();
    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inDecisionTransaction() {
        throw new Error('Not used');
      },
      async inSubmissionTransaction(_b, _p, work) {
        return work({
          now: async () => new Date('2026-11-15T08:05:00.000Z'),
          findLocked: async () => ({ operation, terminalResult: null }),
          insertNew: vi.fn(),
          enqueueDecision: vi.fn(),
          finish,
        });
      },
    };

    const handler = new CloseConfirmationHandler(uow, submissionFingerprint);
    const result = await handler.execute(
      new CloseConfirmationCommand(bankId, paymentId, submission),
    );

    expect(result).toEqual({ error: 'TOO_EARLY' });
    expect(finish).not.toHaveBeenCalled();
  });

  it('finishes with CLOSED ACCEPTANCE_WINDOW_ELAPSED once deadline is reached', async () => {
    const operation = ConfirmationOperation.start({
      bankId,
      paymentId,
      fingerprint: submissionFingerprint(bankId, paymentId, submission),
      acceptUntil: deadline,
      requestEnvelope: submission,
    });

    const finish = vi.fn(async () => ({
      outcome: 'CLOSED' as const,
      bankId,
      paymentId,
      requestFingerprint: operation.fingerprint,
      recordedAt: deadline.toISOString(),
      code: 'ACCEPTANCE_WINDOW_ELAPSED' as const,
    }));

    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inDecisionTransaction() {
        throw new Error('Not used');
      },
      async inSubmissionTransaction(_b, _p, work) {
        return work({
          now: async () => deadline,
          findLocked: async () => ({ operation, terminalResult: null }),
          insertNew: vi.fn(),
          enqueueDecision: vi.fn(),
          finish,
        });
      },
    };

    const handler = new CloseConfirmationHandler(uow, submissionFingerprint);
    const result = await handler.execute(
      new CloseConfirmationCommand(bankId, paymentId, submission),
    );

    expect(finish).toHaveBeenCalledWith(deadline, {
      outcome: 'CLOSED',
      code: 'ACCEPTANCE_WINDOW_ELAPSED',
    });
    expect(result).toMatchObject({
      outcome: 'CLOSED',
      code: 'ACCEPTANCE_WINDOW_ELAPSED',
    });
  });
});
