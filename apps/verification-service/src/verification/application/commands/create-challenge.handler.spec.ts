import { describe, expect, it, vi } from 'vitest';
import type {
  CreateActiveChallengeInput,
  OtpChallengeStorePort,
} from '../ports/otp-challenge-store.port';
import type { OtpVerificationEvidencePort } from '../ports/otp-verification-evidence.port';
import type { OtpEmailRequestedEvent, OtpOutboxPort } from '../ports/otp-outbox.port';
import type { VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';
import { ChallengeAlreadyFinalizedError, CreateChallengeHandler } from './create-challenge.handler';

describe('CreateChallengeHandler', () => {
  const otpKey = 'super-secret-key-32-chars-long-minimum';

  it('creates active challenge in store and emits durable outbox event in PG UoW', async () => {
    let storedInput: CreateActiveChallengeInput | null = null;
    let publishedEvent: OtpEmailRequestedEvent | null = null;
    let markedPublished = false;

    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(async (input) => {
        storedInput = input;
        return {
          kind: 'CREATED' as const,
          generation: 1,
          expiresAt: new Date(Date.now() + 300_000),
          ttlSeconds: 300,
        };
      }),
      markOutboxPublished: vi.fn(async () => {
        markedPublished = true;
      }),
      abortUnpublishedChallenge: vi.fn(async () => {}),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };

    const outbox: OtpOutboxPort = {
      publishOtpEmailRequested: vi.fn(async (event) => {
        publishedEvent = event;
      }),
    };

    const uow: VerificationUnitOfWorkPort = {
      execute: async (fn) => fn({ evidenceRepo, outbox }),
    };

    const handler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey);
    const result = await handler.execute({
      paymentId: 'PAY-123',
      payerId: 'PAYER-456',
      recipientEmail: 'payer@example.com',
      amountVnd: 2_000_000n,
    });

    expect(result.challengeId).toBeDefined();
    expect(result.ttlSeconds).toBe(300);
    expect(result.generation).toBe(1);
    expect(storedInput).not.toBeNull();
    expect(storedInput!.paymentId).toBe('pay-123');
    expect(storedInput!.forceReissue).toBe(false);
    expect(publishedEvent).not.toBeNull();
    expect(publishedEvent!.challengeId).toBe(result.challengeId);
    expect(publishedEvent!.paymentId).toBe('pay-123');
    expect(markedPublished).toBe(true);
  });

  it('recovers missing outbox row idempotently when active Redis challenge still has outboxPending=true', async () => {
    const outboxSpy = vi.fn(async () => {});
    const markSpy = vi.fn(async () => {});

    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(async () => ({
        kind: 'ALREADY_ACTIVE' as const,
        challenge: {
          challengeId: 'existing-chal',
          paymentId: 'pay-123',
          payerId: 'payer-456',
          expiresAt: new Date(Date.now() + 250_000),
          ttlSeconds: 250,
          outboxPending: true,
          generation: 1,
        },
      })),
      markOutboxPublished: markSpy,
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };

    const uow: VerificationUnitOfWorkPort = {
      execute: async (fn) => fn({ evidenceRepo, outbox: { publishOtpEmailRequested: outboxSpy } }),
    };

    const handler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey);
    const result = await handler.execute({
      paymentId: 'PAY-123',
      payerId: 'payer-456',
      recipientEmail: 'payer@example.com',
      amountVnd: 2_000_000n,
    });

    expect(result.challengeId).toBe('existing-chal');
    expect(outboxSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith('pay-123', 'existing-chal');
  });

  it('rolls back Redis challenge if PG outbox transaction fails', async () => {
    const abortSpy = vi.fn(async () => {});
    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(async () => ({
        kind: 'CREATED' as const,
        generation: 1,
        expiresAt: new Date(Date.now() + 300_000),
        ttlSeconds: 300,
      })),
      markOutboxPublished: vi.fn(),
      abortUnpublishedChallenge: abortSpy,
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi.fn(async () => null),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };

    const uow: VerificationUnitOfWorkPort = {
      execute: async () => {
        throw new Error('PG outbox down');
      },
    };

    const handler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey);
    await expect(
      handler.execute({
        paymentId: 'pay-pg-err',
        payerId: 'payer-456',
        recipientEmail: 'payer@example.com',
        amountVnd: 1_000_000n,
      }),
    ).rejects.toThrow('PG outbox down');
    expect(abortSpy).toHaveBeenCalledTimes(1);
  });

  it('retries up to 8 times on active code collision and rejects finalized payments', async () => {
    let calls = 0;
    const store: OtpChallengeStorePort = {
      tryCreateActiveChallenge: vi.fn(async () => {
        calls++;
        if (calls === 1) return { kind: 'CODE_COLLISION' as const };
        return {
          kind: 'CREATED' as const,
          generation: 1,
          expiresAt: new Date(Date.now() + 300_000),
          ttlSeconds: 300,
        };
      }),
      markOutboxPublished: vi.fn(async () => {}),
      abortUnpublishedChallenge: vi.fn(),
      claimDeliveryPayload: vi.fn(),
      evaluateAndLockAttempt: vi.fn(),
      finalizeChallenge: vi.fn(),
    };

    const evidenceRepo: OtpVerificationEvidencePort = {
      findByPaymentId: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          paymentId: 'pay-final',
          status: 'LOCKED',
          codeHash: Buffer.alloc(0),
          result: 'LOCKED',
          verifyIdempotencyKey: null,
          verifiedAt: new Date(),
        }),
      recordVerified: vi.fn(),
      recordLocked: vi.fn(),
    };

    const uow: VerificationUnitOfWorkPort = {
      execute: async (fn) =>
        fn({ evidenceRepo, outbox: { publishOtpEmailRequested: vi.fn(async () => {}) } }),
    };

    const handler = new CreateChallengeHandler(store, evidenceRepo, uow, otpKey);
    const created = await handler.execute({
      paymentId: 'pay-retry',
      payerId: 'payer-456',
      recipientEmail: 'payer@example.com',
      amountVnd: 2_000_000n,
    });
    expect(created.challengeId).toBeDefined();
    expect(calls).toBe(2);

    await expect(
      handler.execute({
        paymentId: 'pay-final',
        payerId: 'payer-456',
        recipientEmail: 'payer@example.com',
        amountVnd: 2_000_000n,
        forceReissue: true,
      }),
    ).rejects.toThrow(ChallengeAlreadyFinalizedError);
  });
});
