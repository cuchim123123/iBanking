import { describe, expect, it, vi } from 'vitest';
import type { RedisClient } from '@ibanking/runtime/redis';
import {
  otpIssuanceHydrationKey,
  otpIssuanceRateKey,
  RedisOtpRateLimiterAdapter,
} from './redis-otp-rate-limiter.adapter';

describe('RedisOtpRateLimiterAdapter', () => {
  it('hydrates sliding-window quota from durable payment_db timestamps on cold Redis miss and enforces quota', async () => {
    const payerId = 'Payer-1111';
    const evalMock = vi
      .fn()
      .mockResolvedValueOnce(['NEEDS_HYDRATION'])
      .mockResolvedValueOnce(['DENIED', '3']);
    const listMock = vi.fn(async () => [
      { id: 'i1', createdAtMs: Date.now() - 10_000 },
      { id: 'i2', createdAtMs: Date.now() - 5_000 },
      { id: 'i3', createdAtMs: Date.now() - 1_000 },
    ]);

    const adapter = new RedisOtpRateLimiterAdapter({ eval: evalMock } as unknown as RedisClient, {
      listRecentIssuanceTimestamps: listMock,
    });

    const allowed = await adapter.consumeIssuanceQuota(payerId, 3, 300);
    expect(allowed).toBe(false);
    expect(listMock).toHaveBeenCalledWith('payer-1111', 300);
    expect(evalMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('ZCOUNT'),
      2,
      otpIssuanceRateKey('payer-1111'),
      otpIssuanceHydrationKey('payer-1111'),
      expect.any(String),
      expect.any(String),
      '3',
      '300',
      expect.any(String),
      expect.any(String),
      'pg:i1',
      expect.any(String),
      'pg:i2',
      expect.any(String),
      'pg:i3',
    );
  });

  it('allows issuance immediately on warm Redis hit and propagates Redis OOM/availability errors fail-closed', async () => {
    const evalMock = vi
      .fn()
      .mockResolvedValueOnce(['ALLOWED', '1'])
      .mockRejectedValueOnce(new Error("OOM command not allowed when used memory > 'maxmemory'."));

    const adapter = new RedisOtpRateLimiterAdapter({ eval: evalMock } as unknown as RedisClient, {
      listRecentIssuanceTimestamps: vi.fn(),
    });

    expect(await adapter.consumeIssuanceQuota('payer-2', 3, 300)).toBe(true);
    await expect(adapter.consumeIssuanceQuota('payer-2', 3, 300)).rejects.toThrow(/OOM/);
  });
});
