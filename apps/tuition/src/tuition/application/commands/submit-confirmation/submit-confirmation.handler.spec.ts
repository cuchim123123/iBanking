import { describe, expect, it, vi } from 'vitest';
import type { Submission } from '@ibanking/contracts/settlement';
import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import { SubmitConfirmationCommand } from './submit-confirmation.command';
import { SubmitConfirmationHandler } from './submit-confirmation.handler';

describe('SubmitConfirmationHandler', () => {
  const bankId = 'BANK_TDTU';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const now = new Date('2026-11-15T08:00:00.000Z');
  const submission: Submission = {
    obligationId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    expectedVersion: 'v1',
    amountVnd: '12000000',
    currency: 'VND',
    acceptUntil: '2026-11-15T08:10:00.000Z',
  };

  it('inserts new confirmation operation, enqueues decision work, and returns QUEUED', async () => {
    const insertNew = vi.fn(async () => undefined);
    const enqueueDecision = vi.fn(async () => undefined);
    let findCalls = 0;
    let savedOp: Parameters<
      Parameters<ConfirmationUnitOfWork['inSubmissionTransaction']>[2]
    >[0] extends never
      ? never
      : unknown;

    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inDecisionTransaction() {
        throw new Error('Not used');
      },
      async inSubmissionTransaction(_b, _p, work) {
        return work({
          now: async () => now,
          findLocked: async () => {
            findCalls += 1;
            if (findCalls === 1) return null;
            return { operation: savedOp as never, terminalResult: null };
          },
          insertNew: async (op) => {
            savedOp = op;
            await insertNew();
          },
          enqueueDecision,
          finish: vi.fn(),
        });
      },
    };

    const handler = new SubmitConfirmationHandler(uow, () => 'a'.repeat(64));
    const result = await handler.execute(
      new SubmitConfirmationCommand(bankId, paymentId, submission),
    );

    expect(insertNew).toHaveBeenCalledTimes(1);
    expect(enqueueDecision).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      outcome: 'QUEUED',
      bankId,
      paymentId,
      acceptUntil: '2026-11-15T08:10:00.000Z',
    });
  });

  it('returns INVALID_WINDOW when submission acceptUntil exceeds University maxWindowSeconds', async () => {
    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inDecisionTransaction() {
        throw new Error('Not used');
      },
      async inSubmissionTransaction(_b, _p, work) {
        return work({
          now: async () => now,
          findLocked: async () => null,
          insertNew: vi.fn(),
          enqueueDecision: vi.fn(),
          finish: vi.fn(),
        });
      },
    };

    const handler = new SubmitConfirmationHandler(uow, () => 'a'.repeat(64));
    const result = await handler.execute(
      new SubmitConfirmationCommand(bankId, paymentId, {
        ...submission,
        acceptUntil: '2026-11-15T09:00:00.000Z',
      }),
    );

    expect(result).toEqual({ error: 'INVALID_WINDOW' });
  });
});
