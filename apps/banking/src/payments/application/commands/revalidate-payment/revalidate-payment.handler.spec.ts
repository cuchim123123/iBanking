import { describe, expect, it, vi } from 'vitest';
import { Payment } from '../../../domain/payment';
import type { UniversitySettlementPort } from '../../ports/external/university-settlement.port';
import type {
  PaymentHoldContext,
  PaymentHoldPort,
} from '../../ports/transactions/payment-settlement.unit-of-work.port';
import { RevalidatePaymentCommand } from './revalidate-payment.command';
import { RevalidatePaymentHandler } from './revalidate-payment.handler';

const tuition = {
  obligationId: '11111111-1111-4111-8111-111111111111',
  amountVnd: '750000',
  version: 'v1',
};

describe('RevalidatePaymentHandler orchestration', () => {
  it('places a hold atomically in one transaction after external obligation lookup', async () => {
    const preflightPayment = Payment.reconstitute({
      id: 'pay-1',
      status: 'PROCESSING',
      failureCode: null,
      tuition,
    });
    const lockedPayment = Payment.reconstitute({
      id: 'pay-1',
      status: 'PROCESSING',
      failureCode: null,
      tuition,
    });

    const saveHeld = vi.fn();
    const saveFailed = vi.fn();
    const ctx: PaymentHoldContext = {
      lockPayment: vi.fn().mockResolvedValue(lockedPayment),
      claimObligationGuard: vi.fn().mockResolvedValue(true),
      reserveFunds: vi.fn().mockResolvedValue(true),
      releaseObligationGuard: vi.fn(),
      acceptUntilDeadline: vi.fn().mockResolvedValue(new Date('2026-11-15T16:00:00.000Z')),
      saveHeld,
      saveFailed,
    };
    const holds: PaymentHoldPort = {
      awaitingHold: vi.fn().mockResolvedValue(preflightPayment),
      withHoldTransaction: vi.fn().mockImplementation((_id, work) => work(ctx)),
    };
    const university: UniversitySettlementPort = {
      lookupObligation: vi.fn().mockResolvedValue({
        kind: 'found',
        obligation: {
          studentId: 'STU001',
          fullName: 'Student One',
          ...tuition,
          status: 'OPEN',
        },
      }),
      resolve: vi.fn(),
    };

    const handler = new RevalidatePaymentHandler(holds, university);
    expect(await handler.execute(new RevalidatePaymentCommand('pay-1'))).toBe('done');
    expect(saveFailed).not.toHaveBeenCalled();
    expect(saveHeld).toHaveBeenCalledTimes(1);
    expect(lockedPayment.status).toBe('AWAITING_UNIVERSITY');
  });

  it('releases obligation guard and fails payment when funds cannot be reserved', async () => {
    const lockedPayment = Payment.reconstitute({
      id: 'pay-2',
      status: 'PROCESSING',
      failureCode: null,
      tuition,
    });
    const releaseObligationGuard = vi.fn();
    const saveFailed = vi.fn();
    const ctx: PaymentHoldContext = {
      lockPayment: vi.fn().mockResolvedValue(lockedPayment),
      claimObligationGuard: vi.fn().mockResolvedValue(true),
      reserveFunds: vi.fn().mockResolvedValue(false),
      releaseObligationGuard,
      acceptUntilDeadline: vi.fn(),
      saveHeld: vi.fn(),
      saveFailed,
    };
    const holds: PaymentHoldPort = {
      awaitingHold: vi.fn().mockResolvedValue(
        Payment.reconstitute({
          id: 'pay-2',
          status: 'PROCESSING',
          failureCode: null,
          tuition,
        }),
      ),
      withHoldTransaction: vi.fn().mockImplementation((_id, work) => work(ctx)),
    };
    const university: UniversitySettlementPort = {
      lookupObligation: vi.fn().mockResolvedValue({
        kind: 'found',
        obligation: {
          studentId: 'STU001',
          fullName: 'Student One',
          ...tuition,
          status: 'OPEN',
        },
      }),
      resolve: vi.fn(),
    };

    const handler = new RevalidatePaymentHandler(holds, university);
    await handler.execute(new RevalidatePaymentCommand('pay-2'));

    expect(releaseObligationGuard).toHaveBeenCalledTimes(1);
    expect(saveFailed).toHaveBeenCalledTimes(1);
    expect(lockedPayment.status).toBe('FAILED');
    expect(lockedPayment.failureCode).toBe('INSUFFICIENT_FUNDS');
  });
});
