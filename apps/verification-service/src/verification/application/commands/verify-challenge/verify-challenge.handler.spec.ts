import { otpUow } from '../../../../../test/otp-harness';
import { describe, expect, it, vi } from 'vitest';
import { VerifyChallengeResult } from '@ibanking/contracts';
import {
  computeOtpFingerprint,
  NodeOtpCryptography,
} from '../../../infrastructure/crypto/node-otp-cryptography.adapter';
import type { OtpChallengeStorePort } from '../../ports/otp-challenge-store.port';
import type {
  OtpVerificationEvidencePort,
  OtpVerificationRecord,
} from '../../ports/otp-verification-evidence.port';
import { VerifyChallengeHandler } from './verify-challenge.handler';

describe('VerifyChallengeHandler', () => {
  const otpKey = 'super-secret-key-32-chars-long-minimum';
  const correctCode = '123456';
  const fingerprint = computeOtpFingerprint(otpKey, correctCode);

  it('fails closed with NOT_FOUND when both Redis and PG verification ledger are empty', async () => {
    const store: OtpChallengeStorePort = {
      findActiveByPaymentId: vi.fn(),
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(async () => ({ kind: 'MISSING' as const })),
      finalizeChallenge: vi.fn(),
    };
    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };
    const uow = otpUow(evidenceRepo, { publishOtpEmailRequested: vi.fn() });

    const handler = new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey));
    const result = await handler.execute({
      paymentId: 'pay-unknown',
      otpCode: correctCode,
    });

    expect(result.result).toBe('NOT_FOUND');
  });

  it('persists durable PG verification + outbox on valid OTP match and finalizes Redis', async () => {
    const publishOtpVerified = vi.fn(async () => {});
    const finalizeSpy = vi.fn(async () => {});

    const store: OtpChallengeStorePort = {
      findActiveByPaymentId: vi.fn(),
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(async () => ({
        kind: 'COMMIT_VERIFIED' as const,
        challengeId: 'chal-1',
        generation: 2,
        payerId: 'payer-1',
        fingerprintHex: fingerprint.toString('hex'),
        expiresAt: new Date(Date.now() + 300_000),
      })),
      finalizeChallenge: finalizeSpy,
    };

    const recorded: OtpVerificationRecord = {
      paymentId: 'pay-1',
      status: 'CONSUMED',
      codeHash: fingerprint,
      result: String(VerifyChallengeResult.SUCCESS),
      verifyIdempotencyKey: 'idem-1',
      verifiedAt: new Date(),
      challenge: { challengeId: 'chal-1', generation: 2 },
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(async () => ({ inserted: true, record: recorded })),
      recordLocked: vi.fn(),
    };

    const uow = otpUow(
      evidenceRepo,
      { publishOtpEmailRequested: vi.fn(), publishOtpVerified },
      {
        challengeId: 'chal-1',
        generation: 2,
        expiresAt: new Date(Date.now() + 300_000),
      },
    );

    const handler = new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey));
    const result = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      verifyIdempotencyKey: 'idem-1',
    });

    expect(result.result).toBe('SUCCESS');
    expect(publishOtpVerified).toHaveBeenCalledWith({
      paymentId: 'pay-1',
      payerId: 'payer-1',
      verifyIdempotencyKey: 'idem-1',
    });
    expect(finalizeSpy).toHaveBeenCalledWith('pay-1', 'chal-1');
  });

  it('persists durable LOCKED evidence when Redis attempts are exhausted (protecting across Redis restart)', async () => {
    const publishOtpFailed = vi.fn(async () => {});
    const finalizeSpy = vi.fn(async () => {});

    const store: OtpChallengeStorePort = {
      findActiveByPaymentId: vi.fn(),
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(async () => ({
        kind: 'COMMIT_LOCKED' as const,
        challengeId: 'chal-1',
        generation: 2,
        payerId: 'payer-1',
        fingerprintHex: fingerprint.toString('hex'),
        expiresAt: new Date(Date.now() + 300_000),
      })),
      finalizeChallenge: finalizeSpy,
    };

    const lockedRecord: OtpVerificationRecord = {
      paymentId: 'pay-locked',
      status: 'LOCKED',
      codeHash: Buffer.alloc(0),
      result: 'LOCKED',
      verifyIdempotencyKey: null,
      verifiedAt: new Date(),
      challenge: { challengeId: 'chal-1', generation: 2 },
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(async () => ({ inserted: true, record: lockedRecord })),
    };

    const uow = otpUow(
      evidenceRepo,
      { publishOtpEmailRequested: vi.fn(), publishOtpFailed },
      {
        challengeId: 'chal-1',
        generation: 2,
        expiresAt: new Date(Date.now() + 300_000),
      },
    );

    const handler = new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey), 3);
    const res = await handler.execute({ paymentId: 'pay-locked', otpCode: '000000' });

    expect(res.result).toBe('LOCKED');
    expect(publishOtpFailed).toHaveBeenCalledWith({
      paymentId: 'pay-locked',
      payerId: 'payer-1',
      reason: 'LOCKED',
    });
    expect(finalizeSpy).toHaveBeenCalled();
  });

  it('enforces idempotent replay from durable PG ledger even when Redis key vanished', async () => {
    const durable: OtpVerificationRecord = {
      paymentId: 'pay-1',
      status: 'CONSUMED',
      codeHash: fingerprint,
      result: String(VerifyChallengeResult.SUCCESS),
      verifyIdempotencyKey: 'verify-key-1',
      verifiedAt: new Date(),
    };

    const evaluateSpy = vi.fn();
    const store: OtpChallengeStorePort = {
      findActiveByPaymentId: vi.fn(),
      tryCreateActiveChallenge: vi.fn(),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: evaluateSpy,
      finalizeChallenge: vi.fn(async () => {}),
    };
    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => durable),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };
    const uow = otpUow(evidenceRepo, { publishOtpEmailRequested: vi.fn() });

    const handler = new VerifyChallengeHandler(store, uow, new NodeOtpCryptography(otpKey));
    const sameRetry = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      verifyIdempotencyKey: 'verify-key-1',
    });
    expect(sameRetry.result).toBe('SUCCESS');

    const wrongCodeReplay = await handler.execute({
      paymentId: 'pay-1',
      otpCode: '000000',
    });
    expect(wrongCodeReplay.result).toBe('ALREADY_CONSUMED');

    const differentKeyReplay = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      verifyIdempotencyKey: 'different-key-2',
    });
    expect(differentKeyReplay.result).toBe('ALREADY_CONSUMED');

    const missingKeyReplay = await handler.execute({ paymentId: 'pay-1', otpCode: correctCode });
    expect(missingKeyReplay.result).toBe('ALREADY_CONSUMED');
    expect(evaluateSpy).not.toHaveBeenCalled();
  });
});
