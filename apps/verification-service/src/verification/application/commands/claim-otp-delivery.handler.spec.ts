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
});
