import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../../database/prisma.service';
import { PrismaPaymentStatusDao } from './prisma-payment-status.dao';

describe('PrismaPaymentStatusDao', () => {
  it('reads payment status and clock_timestamp within one Prisma transaction and short-circuits when missing', async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null);
    const queryRaw = vi.fn();
    const transaction = vi.fn(
      async (
        work: (tx: {
          payment: { findFirst: typeof findFirst };
          $queryRaw: typeof queryRaw;
        }) => Promise<unknown>,
      ) => work({ payment: { findFirst }, $queryRaw: queryRaw }),
    );
    const dao = new PrismaPaymentStatusDao({
      $transaction: transaction,
    } as unknown as PrismaService);

    await expect(dao.find('payer-1', 'payment-missing')).resolves.toBeNull();
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('derives EXPIRED for expired PENDING_OTP challenges and maps AWAITING_UNIVERSITY to PROCESSING', async () => {
    const createdAt = new Date('2026-11-16T00:00:00.000Z');
    const expiredAt = new Date('2026-11-16T00:05:00.000Z');
    const dbNow = new Date('2026-11-16T00:06:00.000Z');

    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'pay-expired',
        obligationId: 'inv-1',
        amountVnd: 1_500_000n,
        status: 'PENDING_OTP',
        createdAt,
        completedAt: null,
        failureCode: null,
        otpDeliveryStatus: 'ACCEPTED_BY_SMTP',
        otpChallenges: [{ status: 'ACTIVE', expiresAt: expiredAt }],
      })
      .mockResolvedValueOnce({
        id: 'pay-awaiting',
        obligationId: 'inv-2',
        amountVnd: 2_000_000n,
        status: 'AWAITING_UNIVERSITY',
        createdAt,
        completedAt: null,
        failureCode: null,
        otpDeliveryStatus: 'ACCEPTED_BY_SMTP',
        otpChallenges: [{ status: 'VERIFIED', expiresAt: expiredAt }],
      });
    const queryRaw = vi.fn().mockResolvedValue([{ now: dbNow }]);
    const transaction = vi.fn(
      async (
        work: (tx: {
          payment: { findFirst: typeof findFirst };
          $queryRaw: typeof queryRaw;
        }) => Promise<unknown>,
      ) => work({ payment: { findFirst }, $queryRaw: queryRaw }),
    );
    const dao = new PrismaPaymentStatusDao({
      $transaction: transaction,
    } as unknown as PrismaService);

    const expiredResult = await dao.find('payer-1', 'pay-expired');
    expect(expiredResult?.status).toBe('EXPIRED');
    expect(expiredResult?.amountVnd).toBe('1500000');

    const awaitingResult = await dao.find('payer-1', 'pay-awaiting');
    expect(awaitingResult?.status).toBe('PROCESSING');
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });
});
