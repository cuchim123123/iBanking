import { randomInt, randomUUID } from 'node:crypto';
import { sealOtpEnvelope } from '@ibanking/runtime';
import { OtpChallenge } from '../../domain/entities/otp-challenge.entity';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import { type VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

const MAX_COLLISION_RETRIES = 8;

export interface CreateChallengeCommand {
  paymentId: string;
  payerId: string;
  recipientEmail: string;
  amountVnd: bigint;
  otpKey?: string;
}

export interface CreateChallengeResult {
  challengeId: string;
  expiresAtIso: string;
  ttlSeconds: number;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export class CreateChallengeHandler {
  constructor(
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly defaultOtpKey?: string,
  ) {}

  async execute(command: CreateChallengeCommand): Promise<CreateChallengeResult> {
    const normalizedPaymentId = command.paymentId.toLowerCase();
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for CreateChallengeHandler');
    }

    return this.uow.execute(async ({ otpRepo, outbox, payloads }) => {
      // 1. Idempotency on payment_id: return existing ACTIVE unexpired challenge without sending duplicate email
      const existing = await otpRepo.findByPaymentId(normalizedPaymentId);
      const now = new Date();
      if (existing && existing.isActiveAndUnexpired(now)) {
        return {
          challengeId: existing.id,
          expiresAtIso: existing.expiresAt.toISOString(),
          ttlSeconds: existing.remainingTtlSeconds(now),
        };
      }

      // 2. Bounded 8-attempt CSPRNG collision retry reclaiming expired ACTIVE rows (F-22 / B5)
      let challenge: OtpChallenge | null = null;
      let sealedEnvelope: Buffer | null = null;

      for (let attempt = 1; attempt <= MAX_COLLISION_RETRIES; attempt++) {
        const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
        const fingerprint = computeOtpFingerprint(otpKey, code);
        const challengeId = existing?.id ?? randomUUID();

        await otpRepo.expireStaleActiveByFingerprint?.(fingerprint);

        const candidate = OtpChallenge.create({
          id: challengeId,
          paymentId: normalizedPaymentId,
          payerId: command.payerId,
          fingerprint,
          ttlSeconds: 300,
        });

        try {
          await otpRepo.save(candidate);
          challenge = candidate;
          sealedEnvelope = sealOtpEnvelope(otpKey, normalizedPaymentId, code);
          break;
        } catch (err) {
          if (isPgUniqueViolation(err) && attempt < MAX_COLLISION_RETRIES) {
            continue;
          }
          throw err;
        }
      }

      if (!challenge || !sealedEnvelope) {
        throw new Error('Failed to allocate unique active OTP code after maximum retries');
      }

      await payloads.saveDeliveryPayload(
        normalizedPaymentId,
        command.recipientEmail,
        sealedEnvelope,
        challenge.expiresAt,
      );
      await outbox.publishOtpEmailRequested({
        paymentId: normalizedPaymentId,
        payerId: command.payerId,
        recipientEmail: command.recipientEmail,
        amountVnd: command.amountVnd,
        expiresAt: challenge.expiresAt,
      });

      return {
        challengeId: challenge.id,
        expiresAtIso: challenge.expiresAt.toISOString(),
        ttlSeconds: 300,
      };
    });
  }
}
