import { randomInt, randomUUID } from 'node:crypto';
import { sealOtpEnvelope } from '@ibanking/runtime';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import { type OtpChallengeStorePort } from '../ports/otp-challenge-store.port';
import { type OtpVerificationEvidencePort } from '../ports/otp-verification-evidence.port';
import { type VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

const MAX_COLLISION_RETRIES = 8;
const DEFAULT_TTL_SECONDS = 300;

export interface CreateChallengeCommand {
  paymentId: string;
  payerId: string;
  recipientEmail: string;
  amountVnd: bigint;
  otpKey?: string;
  ttlSeconds?: number;
  forceReissue?: boolean;
}

export interface CreateChallengeResult {
  challengeId: string;
  expiresAtIso: string;
  ttlSeconds: number;
  generation: number;
}

export class ChallengeAlreadyFinalizedError extends Error {
  constructor(paymentId: string, status: string) {
    super(`OTP challenge for payment ${paymentId} is already ${status} and cannot be reissued`);
    this.name = 'ChallengeAlreadyFinalizedError';
  }
}

export class CreateChallengeHandler {
  constructor(
    private readonly store: OtpChallengeStorePort,
    private readonly evidenceReadRepo: OtpVerificationEvidencePort,
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly defaultOtpKey?: string,
    private readonly defaultTtlSeconds: number = DEFAULT_TTL_SECONDS,
    private readonly maxAttempts: number = 5,
  ) {}

  async execute(command: CreateChallengeCommand): Promise<CreateChallengeResult> {
    const normalizedPaymentId = command.paymentId.toLowerCase();
    const normalizedPayerId = command.payerId.toLowerCase();
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for CreateChallengeHandler');
    }

    const existingEvidence = await this.evidenceReadRepo.findByPaymentId(normalizedPaymentId);
    if (existingEvidence) {
      throw new ChallengeAlreadyFinalizedError(normalizedPaymentId, existingEvidence.status);
    }

    const forceReissue = Boolean(command.forceReissue);
    const ttlSeconds = Math.max(
      1,
      Math.min(command.ttlSeconds ?? this.defaultTtlSeconds, DEFAULT_TTL_SECONDS),
    );
    const minGeneration = forceReissue ? 2 : 1;

    for (let attempt = 1; attempt <= MAX_COLLISION_RETRIES; attempt++) {
      const challengeId = randomUUID();
      const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
      const fingerprintHex = computeOtpFingerprint(otpKey, code).toString('hex');
      const sealedEnvelope = sealOtpEnvelope(otpKey, normalizedPaymentId, code);

      const stored = await this.store.tryCreateActiveChallenge({
        challengeId,
        paymentId: normalizedPaymentId,
        payerId: normalizedPayerId,
        fingerprintHex,
        recipientEmail: command.recipientEmail,
        encryptedOtpBase64: sealedEnvelope.toString('base64'),
        ttlSeconds,
        forceReissue,
        minGeneration,
      });

      if (stored.kind === 'CODE_COLLISION') {
        continue;
      }

      if (stored.kind === 'ALREADY_ACTIVE') {
        const active = stored.challenge;
        if (active.outboxPending) {
          await this.publishEmailRequestedIdempotently(
            active.challengeId,
            active.generation,
            normalizedPaymentId,
            active.payerId || normalizedPayerId,
            command.recipientEmail,
            command.amountVnd,
            active.expiresAt,
          );
        }
        return {
          challengeId: active.challengeId,
          expiresAtIso: active.expiresAt.toISOString(),
          ttlSeconds: active.ttlSeconds,
          generation: active.generation,
        };
      }

      try {
        await this.uow.execute(async ({ evidenceRepo, outbox }) => {
          const racedEvidence = await evidenceRepo.findByPaymentId(normalizedPaymentId);
          if (racedEvidence) {
            throw new ChallengeAlreadyFinalizedError(normalizedPaymentId, racedEvidence.status);
          }

          await outbox.publishOtpEmailRequested({
            challengeId,
            generation: stored.generation,
            paymentId: normalizedPaymentId,
            payerId: normalizedPayerId,
            recipientEmail: command.recipientEmail,
            amountVnd: command.amountVnd,
            expiresAt: stored.expiresAt,
          });
        });
      } catch (err) {
        await this.store
          .abortUnpublishedChallenge(normalizedPaymentId, challengeId, fingerprintHex)
          .catch(() => undefined);
        throw err;
      }

      await this.store.markOutboxPublished(normalizedPaymentId, challengeId).catch(() => undefined);

      return {
        challengeId,
        expiresAtIso: stored.expiresAt.toISOString(),
        ttlSeconds: stored.ttlSeconds,
        generation: stored.generation,
      };
    }

    throw new Error('Failed to allocate unique active OTP code after maximum retries');
  }

  private async publishEmailRequestedIdempotently(
    challengeId: string,
    generation: number,
    paymentId: string,
    payerId: string,
    recipientEmail: string,
    amountVnd: bigint,
    expiresAt: Date,
  ): Promise<void> {
    await this.uow.execute(async ({ evidenceRepo, outbox }) => {
      const racedEvidence = await evidenceRepo.findByPaymentId(paymentId);
      if (racedEvidence) {
        throw new ChallengeAlreadyFinalizedError(paymentId, racedEvidence.status);
      }
      await outbox.publishOtpEmailRequested({
        challengeId,
        generation,
        paymentId,
        payerId,
        recipientEmail,
        amountVnd,
        expiresAt,
      });
    });
    await this.store.markOutboxPublished(paymentId, challengeId).catch(() => undefined);
  }

  get configuredMaxAttempts(): number {
    return this.maxAttempts;
  }
}
