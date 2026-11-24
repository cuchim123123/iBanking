import { timingSafeEqual } from 'node:crypto';
import { VerifyChallengeResult } from '@ibanking/contracts';
import { computeOtpFingerprint } from '../../domain/policies/otp-fingerprint.policy';
import { type VerificationUnitOfWorkPort } from '../ports/verification-unit-of-work.port';

export interface VerifyChallengeCommand {
  paymentId: string;
  otpCode: string;
  otpKey?: string;
  verifyIdempotencyKey?: string;
  maxAttempts?: number;
}

export interface VerifyChallengeOutput {
  result: VerifyChallengeResult;
  remainingAttempts: number;
}

export class VerifyChallengeHandler {
  constructor(
    private readonly uow: VerificationUnitOfWorkPort,
    private readonly defaultOtpKey?: string,
    private readonly defaultMaxAttempts: number = 3,
  ) {}

  async execute(command: VerifyChallengeCommand): Promise<VerifyChallengeOutput> {
    const normalizedPaymentId = command.paymentId.toLowerCase();
    const otpKey = command.otpKey ?? this.defaultOtpKey;
    if (!otpKey) {
      throw new Error('OTP HMAC key is required for VerifyChallengeHandler');
    }
    const maxAttempts = command.maxAttempts ?? this.defaultMaxAttempts;
    const candidateFingerprint = computeOtpFingerprint(otpKey, command.otpCode);

    return this.uow.execute(async ({ otpRepo, outbox, payloads }) => {
      // 1. Acquire row lock on active challenge FIRST so concurrent retries serialize before reading verification history
      const challenge = await otpRepo.findByPaymentId(normalizedPaymentId);

      // 2. Idempotency Check: if already verified, return SUCCESS ONLY when codeHash (& key if stored) match (F-20 / B3)
      const previousVerification = await otpRepo.getVerification(normalizedPaymentId);
      if (previousVerification) {
        const hashMatches =
          candidateFingerprint.length === previousVerification.codeHash.length &&
          timingSafeEqual(candidateFingerprint, previousVerification.codeHash);
        const keyMatches =
          !previousVerification.verifyIdempotencyKey ||
          !command.verifyIdempotencyKey ||
          previousVerification.verifyIdempotencyKey === command.verifyIdempotencyKey;

        if (hashMatches && keyMatches) {
          return {
            result: Number(previousVerification.result) as VerifyChallengeResult,
            remainingAttempts: 0,
          };
        }

        return {
          result: VerifyChallengeResult.ALREADY_CONSUMED,
          remainingAttempts: 0,
        };
      }

      if (!challenge) {
        return {
          result: VerifyChallengeResult.NOT_FOUND,
          remainingAttempts: 0,
        };
      }

      // 3. Verify domain rules
      const decision = challenge.verify(candidateFingerprint, new Date(), maxAttempts);

      let mappedResult: VerifyChallengeResult;
      switch (decision) {
        case 'VALID':
          mappedResult = VerifyChallengeResult.SUCCESS;
          break;
        case 'ALREADY_CONSUMED':
          mappedResult = VerifyChallengeResult.ALREADY_CONSUMED;
          break;
        case 'INVALID':
          mappedResult = VerifyChallengeResult.INVALID_CODE;
          break;
        case 'EXPIRED':
          mappedResult = VerifyChallengeResult.EXPIRED;
          break;
        case 'LOCKED':
          mappedResult = VerifyChallengeResult.LOCKED;
          break;
        default:
          mappedResult = VerifyChallengeResult.UNSPECIFIED;
      }

      // 4. Persist updated challenge state only when transition occurred
      if (decision !== 'ALREADY_CONSUMED') {
        await otpRepo.save(challenge);
      }

      // 5. If terminal success, record verification, scrub ciphertext, and emit outbox event (F-19 / B2)
      if (mappedResult === VerifyChallengeResult.SUCCESS) {
        await otpRepo.recordVerification(
          normalizedPaymentId,
          candidateFingerprint,
          String(mappedResult),
          command.verifyIdempotencyKey,
        );
        await payloads.scrubDeliveryPayload?.(normalizedPaymentId);
        await outbox.publishOtpVerified?.({
          paymentId: normalizedPaymentId,
          payerId: challenge.payerId,
          verifyIdempotencyKey: command.verifyIdempotencyKey,
        });
      } else if (
        mappedResult === VerifyChallengeResult.EXPIRED ||
        mappedResult === VerifyChallengeResult.LOCKED
      ) {
        await payloads.scrubDeliveryPayload?.(normalizedPaymentId);
        await outbox.publishOtpFailed?.({
          paymentId: normalizedPaymentId,
          payerId: challenge.payerId,
          reason: mappedResult === VerifyChallengeResult.EXPIRED ? 'EXPIRED' : 'LOCKED',
        });
      }

      const remainingAttempts = Math.max(0, maxAttempts - challenge.failedAttempts);

      return {
        result: mappedResult,
        remainingAttempts,
      };
    });
  }
}
