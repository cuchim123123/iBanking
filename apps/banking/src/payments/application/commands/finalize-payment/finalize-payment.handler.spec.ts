import { describe, expect, it, vi } from 'vitest';
import type { TerminalResult } from '@ibanking/contracts/settlement';
import { Money } from '../../../domain/money';
import { Payment } from '../../../domain/payment';
import type { PaymentFinalizationUnitOfWork } from '../../ports/transactions/payment-settlement.unit-of-work.port';
import { FinalizePaymentCommand } from './finalize-payment.command';
import { FinalizePaymentHandler } from './finalize-payment.handler';

describe('FinalizePaymentHandler', () => {
  const bankId = 'BANK_TDTU';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const fingerprint = 'b'.repeat(64);

  const acceptedResult: TerminalResult = {
    outcome: 'ACCEPTED',
    bankId,
    paymentId: paymentId.toUpperCase(),
    requestFingerprint: fingerprint,
    recordedAt: '2026-11-15T08:05:00.000Z',
    settlementId: 'c11d4fae-7dec-11d0-a765-00a0c91e6bf2',
  };

  function makeAwaitingPayment() {
    return Payment.reconstitute({
      id: paymentId,
      status: 'AWAITING_UNIVERSITY',
      failureCode: null,
      tuition: {
        obligationId: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
        amountVnd: '12000000',
        version: 'v1',
      },
      dispatch: {
        permitted: true,
        fingerprint,
        terminal: null,
      },
    });
  }

  it('captures payment regardless of UUID hex casing in inquiry/export evidence', async () => {
    const payment = makeAwaitingPayment();
    const persist = vi.fn(async () => true);
    const completeResolve = vi.fn(async () => undefined);
    const quarantine = vi.fn(async () => false as const);

    const uow: PaymentFinalizationUnitOfWork = {
      async finalize(_result, _evidence, work) {
        return work({
          loadPayment: async () => payment,
          recordCallback: async () => true,
          activeHoldAmount: async () => Money.from('12000000'),
          persist,
          completeResolve,
          quarantine,
        });
      },
    };

    const handler = new FinalizePaymentHandler(uow, bankId);
    const finalized = await handler.execute(
      new FinalizePaymentCommand(acceptedResult, {
        source: 'INQUIRY',
        expectedPaymentId: paymentId,
      }),
    );

    expect(finalized).toBe(true);
    expect(quarantine).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ kind: 'CAPTURE' }));
    expect(completeResolve).toHaveBeenCalledTimes(1);
  });

  it('quarantines conflicting paymentId on non-callback sources or mismatched bankId', async () => {
    const quarantine = vi.fn(async () => false as const);
    const loadPayment = vi.fn();

    const uow: PaymentFinalizationUnitOfWork = {
      async finalize(_result, _evidence, work) {
        return work({
          loadPayment,
          recordCallback: async () => true,
          activeHoldAmount: async () => Money.from('12000000'),
          persist: vi.fn(),
          completeResolve: vi.fn(),
          quarantine,
        });
      },
    };

    const handler = new FinalizePaymentHandler(uow, bankId);
    const finalized = await handler.execute(
      new FinalizePaymentCommand(acceptedResult, {
        source: 'EXPORT',
        expectedPaymentId: '00000000-0000-0000-0000-000000000000',
      }),
    );

    expect(finalized).toBe(false);
    expect(quarantine).toHaveBeenCalledWith('IDENTITY_MISMATCH');
    expect(loadPayment).not.toHaveBeenCalled();
  });

  it('quarantines duplicate eventId conflicts on callback source', async () => {
    const payment = makeAwaitingPayment();
    const quarantine = vi.fn(async () => false as const);

    const uow: PaymentFinalizationUnitOfWork = {
      async finalize(_result, _evidence, work) {
        return work({
          loadPayment: async () => payment,
          recordCallback: async () => false,
          activeHoldAmount: async () => Money.from('12000000'),
          persist: vi.fn(),
          completeResolve: vi.fn(),
          quarantine,
        });
      },
    };

    const handler = new FinalizePaymentHandler(uow, bankId);
    const finalized = await handler.execute(
      new FinalizePaymentCommand(
        { ...acceptedResult, paymentId },
        { source: 'CALLBACK', eventId: 'evt-duplicate' },
      ),
    );

    expect(finalized).toBe(false);
    expect(quarantine).toHaveBeenCalledWith('EVENT_ID_CONFLICT');
  });
});
