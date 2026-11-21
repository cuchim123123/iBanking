import { describe, it, expect } from 'vitest';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { VerifyChallengeHandler } from './verify-challenge.handler';
import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import type {
  OtpChallengeRepositoryPort,
  OtpVerificationRecord,
} from '../ports/otp-challenge.repository.port';
import type { VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

describe('VerifyChallengeHandler', () => {
  const otpKey = 'super-secret-key-32-chars-long-minimum';
  const correctCode = '123456';
  const fingerprint = computeOtpFingerprint(otpKey, correctCode);

  it('returns NOT_FOUND if challenge does not exist', async () => {
    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => null,
      save: async () => {},
      recordVerification: async () => {},
      getVerification: async () => null,
    };
    const mockPayloads = {
      saveDeliveryPayload: async () => {},
      claimDeliveryPayload: async () => null,
    };
    const mockUow: VerificationUnitOfWorkPort = {
      execute: async (fn) =>
        fn({
          otpRepo: mockRepo,
          outbox: { publishOtpEmailRequested: async () => {} },
          payloads: mockPayloads,
        }),
    };

    const handler = new VerifyChallengeHandler(mockUow);
    const result = await handler.execute({
      paymentId: 'pay-unknown',
      otpCode: correctCode,
      otpKey,
    });

    expect(result.result).toBe(VerifyChallengeResult.NOT_FOUND);
  });

  it('successfully verifies correct code and records verification', async () => {
    const challenge = OtpChallenge.create({
      id: 'chal-1',
      paymentId: 'pay-1',
      payerId: 'payer-1',
      fingerprint,
    });

    let recordedVerification: { paymentId: string; result: string } | null = null;
    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => challenge,
      save: async () => {},
      recordVerification: async (paymentId, _hash, result) => {
        recordedVerification = { paymentId, result };
      },
      getVerification: async () => null,
    };
    const mockPayloads = {
      saveDeliveryPayload: async () => {},
      claimDeliveryPayload: async () => null,
    };
    const mockUow: VerificationUnitOfWorkPort = {
      execute: async (fn) =>
        fn({
          otpRepo: mockRepo,
          outbox: { publishOtpEmailRequested: async () => {} },
          payloads: mockPayloads,
        }),
    };

    const handler = new VerifyChallengeHandler(mockUow);
    const result = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      otpKey,
    });

    expect(result.result).toBe(VerifyChallengeResult.SUCCESS);
    expect(challenge.status).toBe('CONSUMED');
    expect(recordedVerification).toEqual({
      paymentId: 'pay-1',
      result: String(VerifyChallengeResult.SUCCESS),
    });
  });

  it('returns idempotent SUCCESS only when codeHash matches, and ALREADY_CONSUMED when a different code is sent (F-20 / B3)', async () => {
    const previous: OtpVerificationRecord = {
      paymentId: 'pay-1',
      codeHash: fingerprint,
      result: String(VerifyChallengeResult.SUCCESS),
      verifyIdempotencyKey: 'verify-key-1',
      verifiedAt: new Date(),
    };

    const mockRepo: OtpChallengeRepositoryPort = {
      findByPaymentId: async () => null,
      save: async () => {},
      recordVerification: async () => {},
      getVerification: async () => previous,
    };
    const mockPayloads = {
      saveDeliveryPayload: async () => {},
      claimDeliveryPayload: async () => null,
    };
    const mockUow: VerificationUnitOfWorkPort = {
      execute: async (fn) =>
        fn({
          otpRepo: mockRepo,
          outbox: { publishOtpEmailRequested: async () => {} },
          payloads: mockPayloads,
        }),
    };

    const handler = new VerifyChallengeHandler(mockUow);
    const sameRetry = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      otpKey,
      verifyIdempotencyKey: 'verify-key-1',
    });
    expect(sameRetry.result).toBe(VerifyChallengeResult.SUCCESS);

    const wrongCodeReplay = await handler.execute({
      paymentId: 'pay-1',
      otpCode: '000000',
      otpKey,
    });
    expect(wrongCodeReplay.result).toBe(VerifyChallengeResult.ALREADY_CONSUMED);

    const differentKeyReplay = await handler.execute({
      paymentId: 'pay-1',
      otpCode: correctCode,
      otpKey,
      verifyIdempotencyKey: 'different-key-2',
    });
    expect(differentKeyReplay.result).toBe(VerifyChallengeResult.ALREADY_CONSUMED);
  });
});
