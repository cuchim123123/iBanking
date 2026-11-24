import { describe, expect, it, vi } from 'vitest';
import { ClaimOtpDeliveryResult } from '@ibanking/contracts';
import { sealOtpEnvelope } from '@ibanking/runtime';
import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import type { VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';
import { ClaimOtpDeliveryHandler } from './claim-otp-delivery.handler';

describe('ClaimOtpDeliveryHandler', () => {
  const otpKey = 'my-development-secret-key-at-least-32-chars!';
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const payerId = '22222222-2222-4222-8222-222222222222';
  const recipientEmail = 'payer@example.com';
  const code = '123456';
  const fingerprint = computeOtpFingerprint(otpKey, code);

  it('claims and decrypts delivery payload when challenge is ACTIVE', async () => {
    const challenge = OtpChallenge.create({
      id: 'challenge-1',
      paymentId,
      payerId,
      fingerprint,
      ttlSeconds: 300,
    });

    const encryptedOtp = sealOtpEnvelope(otpKey, paymentId, code);

    const mockUow: VerificationUnitOfWorkPort = {
      execute: vi.fn(async (work) => {
        return work({
          otpRepo: {
            findByPaymentId: vi.fn().mockResolvedValue(challenge),
            save: vi.fn(),
            recordVerification: vi.fn(),
          },
          outbox: {
            publishOtpEmailRequested: vi.fn(),
          },
          payloads: {
            saveDeliveryPayload: vi.fn(),
            claimDeliveryPayload: vi.fn().mockResolvedValue({
              recipientEmail,
              encryptedOtp,
              expiresAt: challenge.expiresAt,
            }),
          },
        });
      }),
    };

    const handler = new ClaimOtpDeliveryHandler(mockUow);
    const result = await handler.execute({ paymentId: paymentId.toUpperCase(), otpKey });

    expect(result.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(result.otpCode).toBe(code);
    expect(result.recipientEmail).toBe(recipientEmail);
  });

  it('returns ALREADY_CONSUMED when challenge status is CONSUMED without claiming payload', async () => {
    const challenge = OtpChallenge.create({
      id: 'challenge-1',
      paymentId,
      payerId,
      fingerprint,
      ttlSeconds: 300,
    });
    challenge.consume();

    const claimSpy = vi.fn();
    const mockUow: VerificationUnitOfWorkPort = {
      execute: vi.fn(async (work) => {
        return work({
          otpRepo: {
            findByPaymentId: vi.fn().mockResolvedValue(challenge),
            save: vi.fn(),
            recordVerification: vi.fn(),
          },
          outbox: {
            publishOtpEmailRequested: vi.fn(),
          },
          payloads: {
            saveDeliveryPayload: vi.fn(),
            claimDeliveryPayload: claimSpy,
          },
        });
      }),
    };

    const handler = new ClaimOtpDeliveryHandler(mockUow);
    const result = await handler.execute({ paymentId, otpKey });

    expect(result.result).toBe(ClaimOtpDeliveryResult.ALREADY_CONSUMED);
    expect(result.otpCode).toBe('');
    expect(claimSpy).not.toHaveBeenCalled();
  });

  it('returns NOT_FOUND when challenge does not exist', async () => {
    const mockUow: VerificationUnitOfWorkPort = {
      execute: vi.fn(async (work) => {
        return work({
          otpRepo: {
            findByPaymentId: vi.fn().mockResolvedValue(null),
            save: vi.fn(),
            recordVerification: vi.fn(),
          },
          outbox: {
            publishOtpEmailRequested: vi.fn(),
          },
          payloads: {
            saveDeliveryPayload: vi.fn(),
            claimDeliveryPayload: vi.fn(),
          },
        });
      }),
    };

    const handler = new ClaimOtpDeliveryHandler(mockUow);
    const result = await handler.execute({ paymentId, otpKey });

    expect(result.result).toBe(ClaimOtpDeliveryResult.NOT_FOUND);
  });

  it('forwards configured leaseDurationMs and allows reclaim once lease expires while returning NOT_FOUND while active', async () => {
    const challenge = OtpChallenge.create({
      id: 'challenge-1',
      paymentId,
      payerId,
      fingerprint,
      ttlSeconds: 300,
    });
    const encryptedOtp = sealOtpEnvelope(otpKey, paymentId, code);
    const claimSpy = vi
      .fn()
      .mockResolvedValueOnce({ recipientEmail, encryptedOtp, expiresAt: challenge.expiresAt })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ recipientEmail, encryptedOtp, expiresAt: challenge.expiresAt });

    const mockUow: VerificationUnitOfWorkPort = {
      execute: vi.fn(async (work) =>
        work({
          otpRepo: {
            findByPaymentId: vi.fn().mockResolvedValue(challenge),
            save: vi.fn(),
            recordVerification: vi.fn(),
          },
          outbox: { publishOtpEmailRequested: vi.fn() },
          payloads: {
            saveDeliveryPayload: vi.fn(),
            claimDeliveryPayload: claimSpy,
          },
        }),
      ),
    };

    const handler = new ClaimOtpDeliveryHandler(mockUow, otpKey, 10_000);
    const first = await handler.execute({ paymentId, leaseDurationMs: 5_000 });
    const concurrentBlocked = await handler.execute({ paymentId, leaseDurationMs: 5_000 });
    const afterLeaseExpiry = await handler.execute({ paymentId, leaseDurationMs: 5_000 });

    expect(first.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(first.otpCode).toBe(code);
    expect(concurrentBlocked.result).toBe(ClaimOtpDeliveryResult.NOT_FOUND);
    expect(concurrentBlocked.otpCode).toBe('');
    expect(afterLeaseExpiry.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(afterLeaseExpiry.otpCode).toBe(code);
    expect(claimSpy).toHaveBeenCalledWith(paymentId.toLowerCase(), 5_000);
  });

  it('persists EXPIRED status and scrubs encrypted payload once OTP expires', async () => {
    const expiredChallenge = OtpChallenge.reconstitute({
      id: 'challenge-1',
      paymentId,
      payerId,
      fingerprint,
      status: 'ACTIVE',
      failedAttempts: 0,
      createdAt: new Date(Date.now() - 400_000),
      expiresAt: new Date(Date.now() - 60_000),
    });

    const saveSpy = vi.fn();
    const scrubSpy = vi.fn();
    const claimSpy = vi.fn();

    const mockUow: VerificationUnitOfWorkPort = {
      execute: vi.fn(async (work) =>
        work({
          otpRepo: {
            findByPaymentId: vi.fn().mockResolvedValue(expiredChallenge),
            save: saveSpy,
            recordVerification: vi.fn(),
          },
          outbox: { publishOtpEmailRequested: vi.fn() },
          payloads: {
            saveDeliveryPayload: vi.fn(),
            claimDeliveryPayload: claimSpy,
            scrubDeliveryPayload: scrubSpy,
          },
        }),
      ),
    };

    const handler = new ClaimOtpDeliveryHandler(mockUow, otpKey);
    const result = await handler.execute({ paymentId });

    expect(result.result).toBe(ClaimOtpDeliveryResult.EXPIRED);
    expect(saveSpy).toHaveBeenCalledWith(expiredChallenge);
    expect(expiredChallenge.status).toBe('EXPIRED');
    expect(scrubSpy).toHaveBeenCalledWith(paymentId.toLowerCase());
    expect(claimSpy).not.toHaveBeenCalled();
  });
});
