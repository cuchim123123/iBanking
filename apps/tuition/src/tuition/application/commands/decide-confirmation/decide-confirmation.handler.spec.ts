import { describe, expect, it, vi } from 'vitest';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import { ConfirmationOperation } from '../../../domain/confirmation-operation';
import { TuitionObligation } from '../../../domain/tuition-obligation';
import type {
  ConfirmationDecisionContext,
  ConfirmationUnitOfWork,
} from '../../ports/transactions/confirmation.unit-of-work.port';
import { DecideConfirmationCommand } from './decide-confirmation.command';
import { DecideConfirmationHandler } from './decide-confirmation.handler';

describe('DecideConfirmationHandler', () => {
  const bankId = 'BANK_TDTU';
  const obligationId = 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const fingerprint = 'a'.repeat(64);
  const now = new Date('2026-11-15T08:00:00.000Z');
  const acceptUntil = new Date('2026-11-15T08:15:00.000Z');

  it('decides inside a single UoW using the loaded obligation identity and marks it paid', async () => {
    const operation = ConfirmationOperation.start({
      bankId,
      paymentId,
      fingerprint,
      acceptUntil,
      requestEnvelope: {
        obligationId,
        expectedVersion: 'v1',
        amountVnd: '12000000',
        currency: 'VND',
        acceptUntil: acceptUntil.toISOString(),
      },
    });
    // Real canonical studentId ('52200042') loaded from DB, never hardcoded placeholder.
    const obligation = TuitionObligation.create({
      id: obligationId,
      studentId: '52200042',
      amount: '12000000',
      version: 'v1',
      status: 'OPEN',
    });

    const markObligationPaid = vi.fn<ConfirmationDecisionContext['markObligationPaid']>(
      async () => undefined,
    );
    const finish = vi.fn<ConfirmationDecisionContext['finish']>(
      async (_ts, decision): Promise<TerminalResult> => ({
        outcome: 'ACCEPTED',
        bankId,
        paymentId,
        requestFingerprint: fingerprint,
        recordedAt: now.toISOString(),
        settlementId: decision.outcome === 'ACCEPTED' ? decision.settlementId : 'unexpected',
      }),
    );

    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inSubmissionTransaction() {
        throw new Error('Not used');
      },
      async inDecisionTransaction(txBankId, txPaymentId, work) {
        expect(txBankId).toBe(bankId);
        expect(txPaymentId).toBe(paymentId);
        return work({
          decisionTime: async () => now,
          loadOperation: async () => operation,
          lockObligation: async (id) => {
            expect(id).toBe(obligationId);
            return obligation;
          },
          markObligationPaid,
          finish,
        });
      },
    };

    const handler = new DecideConfirmationHandler(uow, bankId, () => 'settlement');
    await handler.execute(new DecideConfirmationCommand(paymentId));

    expect(obligation.status).toBe('PAID');
    expect(markObligationPaid).toHaveBeenCalledTimes(1);
    expect(markObligationPaid.mock.calls[0]?.[0].studentId.value).toBe('52200042');
    expect(markObligationPaid.mock.calls[0]?.[0].status).toBe('PAID');
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish.mock.calls[0]?.[1].outcome).toBe('ACCEPTED');
  });

  it('finishes with REJECTED OBLIGATION_NOT_FOUND when obligation does not exist', async () => {
    const operation = ConfirmationOperation.start({
      bankId,
      paymentId,
      fingerprint,
      acceptUntil,
      requestEnvelope: {
        obligationId,
        expectedVersion: 'v1',
        amountVnd: '12000000',
        currency: 'VND',
        acceptUntil: acceptUntil.toISOString(),
      },
    });

    const markObligationPaid = vi.fn<ConfirmationDecisionContext['markObligationPaid']>(
      async () => undefined,
    );
    const finish = vi.fn<ConfirmationDecisionContext['finish']>(
      async (_ts, decision): Promise<TerminalResult> => ({
        outcome: 'REJECTED',
        bankId,
        paymentId,
        requestFingerprint: fingerprint,
        recordedAt: now.toISOString(),
        code: decision.outcome === 'REJECTED' ? decision.code : 'INELIGIBLE',
      }),
    );

    const uow: ConfirmationUnitOfWork = {
      maxWindowSeconds: () => 930,
      async inSubmissionTransaction() {
        throw new Error('Not used');
      },
      async inDecisionTransaction(_txBankId, _txPaymentId, work) {
        return work({
          decisionTime: async () => now,
          loadOperation: async () => operation,
          lockObligation: async () => null,
          markObligationPaid,
          finish,
        });
      },
    };

    const handler = new DecideConfirmationHandler(uow, bankId, () => 'settlement');
    await handler.execute(new DecideConfirmationCommand(paymentId));

    expect(markObligationPaid).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(now, {
      outcome: 'REJECTED',
      code: 'OBLIGATION_NOT_FOUND',
    });
  });
});
