import { describe, expect, it, vi } from 'vitest';
import { ClaimOtpDeliveryResult } from '@ibanking/contracts';
import { sealOtpEnvelope } from '@ibanking/runtime';
import type { OtpChallengeStorePort } from '../ports/otp-challenge-store.port';
import type { OtpVerificationEvidencePort } from '../ports/otp-verification-evidence.port';
import { ClaimOtpDeliveryHandler } from './claim-otp-delivery.handler';

describe('ClaimOtpDeliveryHandler', () => {
  const otpKey = 'my-development-secret-key-at-least-32-chars!';
  const paymentId = '11111111-1111-4111-8111-111111111111';
  const payerId = '22222222-2222-4222-8222-222222222222';
  const recipientEmail = 'payer@example.com';
  const code = '123456';
  const expiresAt = new Date(Date.now() + 300_000);

  const emptyEvidenceRepo = (): OtpVerificationEvidencePort => ({
    findByPaymentId: vi.fn(async () => null),
    recordVerified: vi.fn(),
    recordLocked: vi.fn(),
  });

  it('claims and decrypts delivery payload when challenge is ACTIVE in Redis', async () => {
    const encryptedOtp = sealOtpEnvelope(otpKey, paymentId, code);
    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(async () => ({
        kind: 'CLAIMED' as const,
        challengeId: 'challenge-1',
        recipientEmail,
        encryptedOtp,
        expiresAt,
      })),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const handler = new ClaimOtpDeliveryHandler(store, emptyEvidenceRepo(), otpKey);
    const result = await handler.execute({ paymentId: paymentId.toUpperCase() });

    expect(result.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(result.otpCode).toBe(code);
    expect(result.recipientEmail).toBe(recipientEmail);
  });

  it('returns ALREADY_CONSUMED when challenge is verified in durable PG ledger after Redis miss', async () => {
    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(async () => ({ kind: 'NOT_FOUND' as const })),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => ({
        paymentId,
        status: 'CONSUMED' as const,
        codeHash: Buffer.from('fp'),
        result: '1',
        verifyIdempotencyKey: null,
        verifiedAt: new Date(),
      })),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };

    const handler = new ClaimOtpDeliveryHandler(store, evidenceRepo, otpKey);
    const result = await handler.execute({ paymentId });

    expect(result.result).toBe(ClaimOtpDeliveryResult.ALREADY_CONSUMED);
    expect(result.otpCode).toBe('');
  });

  it('blocks concurrent claims while delivery lease is active and permits reclaim once expired', async () => {
    const encryptedOtp = sealOtpEnvelope(otpKey, paymentId, code);
    const claimSpy = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'CLAIMED',
        challengeId: 'challenge-1',
        recipientEmail,
        encryptedOtp,
        expiresAt,
      })
      .mockResolvedValueOnce({ kind: 'LEASE_ACTIVE' })
      .mockResolvedValueOnce({
        kind: 'CLAIMED',
        challengeId: 'challenge-1',
        recipientEmail,
        encryptedOtp,
        expiresAt,
      });

    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: claimSpy,
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const handler = new ClaimOtpDeliveryHandler(store, emptyEvidenceRepo(), otpKey, 10_000);
    const first = await handler.execute({ paymentId, leaseDurationMs: 5_000 });
    const blocked = await handler.execute({ paymentId, leaseDurationMs: 5_000 });
    const reclaimed = await handler.execute({ paymentId, leaseDurationMs: 5_000 });

    expect(first.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(first.otpCode).toBe(code);
    expect(blocked.result).toBe(ClaimOtpDeliveryResult.NOT_FOUND);
    expect(reclaimed.result).toBe(ClaimOtpDeliveryResult.SUCCESS);
    expect(reclaimed.otpCode).toBe(code);
  });

  it('returns EXPIRED when active challenge TTL expired and ALREADY_CONSUMED when superseded', async () => {
    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'EXPIRED', payerId, expiresAt })
        .mockResolvedValueOnce({ kind: 'SUPERSEDED', expiresAt }),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const handler = new ClaimOtpDeliveryHandler(store, emptyEvidenceRepo(), otpKey);
    const expired = await handler.execute({ paymentId });
    const superseded = await handler.execute({ paymentId, expectedChallengeId: 'old-chal' });

    expect(expired.result).toBe(ClaimOtpDeliveryResult.EXPIRED);
    expect(superseded.result).toBe(ClaimOtpDeliveryResult.ALREADY_CONSUMED);
  });
});
