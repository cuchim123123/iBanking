import { describe, expect, it, vi } from 'vitest';
import { Payment } from '../../../domain/payment';
import type {
  AuthorizationResult,
  PaymentAuthorizationUnitOfWork,
} from '../../ports/transactions/payment-authorization.unit-of-work.port';
import { VerifyOtpCommand } from './verify-otp.command';
import { VerifyOtpHandler } from './verify-otp.handler';

describe('VerifyOtpHandler', () => {
  const payerId = 'payer-1';
  const paymentId = 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1';
  const key = 'verify-key-1';
  const now = new Date('2026-11-15T08:00:00.000Z');
  const expiresAt = new Date('2026-11-15T08:05:00.000Z');

  function makePendingPayment(failedAttempts = 0) {
    return Payment.reconstitute({
      id: paymentId,
      status: 'PENDING_OTP',
      failureCode: null,
      tuition: { obligationId: 'inv-1', amountVnd: '12000000', version: 'v1' },
      challenge: { id: 'chal-1', status: 'ACTIVE', failedAttempts, expiresAt },
    });
  }

  it('authorizes payment, saves state, enqueues revalidation, and stores idempotent result', async () => {
    const payment = makePendingPayment();
    const save = vi.fn(async () => undefined);
    const saveResult = vi.fn(async () => undefined);
    const enqueueRevalidation = vi.fn(async () => undefined);

    const uow: PaymentAuthorizationUnitOfWork = {
      async execute(_payerId, work) {
        return work({
          payments: {
            load: async () => ({ payment, matches: true }),
            save,
          },
          findReplay: async () => null,
          saveResult,
          now: async () => now,
          enqueueRevalidation,
        });
      },
    };

    const handler = new VerifyOtpHandler(uow, 5);
    const result = await handler.execute(
      new VerifyOtpCommand({ payerId, key, paymentId, otp: '123456' }),
    );

    expect(result).toEqual({ paymentId, status: 'PROCESSING' });
    expect(save).toHaveBeenCalledTimes(1);
    expect(enqueueRevalidation).toHaveBeenCalledWith(paymentId);
    expect(saveResult).toHaveBeenCalledWith(expect.any(VerifyOtpCommand), {
      paymentId,
      status: 'PROCESSING',
    });
  });

  it('returns cached replay immediately without touching payment repository', async () => {
    const replay: AuthorizationResult = { paymentId, status: 'PROCESSING' };
    const load = vi.fn();

    const uow: PaymentAuthorizationUnitOfWork = {
      async execute(_payerId, work) {
        return work({
          payments: { load, save: vi.fn() },
          findReplay: async () => replay,
          saveResult: vi.fn(),
          now: async () => now,
          enqueueRevalidation: vi.fn(),
        });
      },
    };

    const handler = new VerifyOtpHandler(uow, 5);
    const result = await handler.execute(
      new VerifyOtpCommand({ payerId, key, paymentId, otp: '123456' }),
    );

    expect(result).toEqual(replay);
    expect(load).not.toHaveBeenCalled();
  });

  it('persists OTP_INVALID attempt increment and locks on final allowed failure without queuing revalidation', async () => {
    const payment = makePendingPayment(4);
    const save = vi.fn(async () => undefined);
    const saveResult = vi.fn(async () => undefined);
    const enqueueRevalidation = vi.fn(async () => undefined);

    const uow: PaymentAuthorizationUnitOfWork = {
      async execute(_payerId, work) {
        return work({
          payments: {
            load: async () => ({ payment, matches: false }),
            save,
          },
          findReplay: async () => null,
          saveResult,
          now: async () => now,
          enqueueRevalidation,
        });
      },
    };

    const handler = new VerifyOtpHandler(uow, 5);
    const result = await handler.execute(
      new VerifyOtpCommand({ payerId, key, paymentId, otp: '000000' }),
    );

    expect(result).toEqual({ error: 'OTP_ATTEMPTS_EXCEEDED' });
    expect(save).toHaveBeenCalledTimes(1);
    expect(enqueueRevalidation).not.toHaveBeenCalled();
    expect(saveResult).toHaveBeenCalledWith(expect.any(VerifyOtpCommand), {
      error: 'OTP_ATTEMPTS_EXCEEDED',
    });
  });
});
