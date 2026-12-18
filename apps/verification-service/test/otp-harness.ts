import { vi } from 'vitest';
import type { OtpChallengeHead } from '../src/verification/application/ports/otp-challenge-head.port';
import type { OtpChallengeStorePort } from '../src/verification/application/ports/otp-challenge-store.port';
import type { OtpVerificationEvidencePort } from '../src/verification/application/ports/otp-verification-evidence.port';
import type { OtpOutboxPort } from '../src/verification/application/ports/otp-outbox.port';
import type { VerificationUnitOfWorkPort } from '../src/verification/application/ports/verification-unit-of-work.port';

export function otpStore(overrides: Partial<OtpChallengeStorePort> = {}): OtpChallengeStorePort {
  return {
    findActiveByPaymentId: vi.fn(async () => null),
    tryCreateActiveChallenge: vi.fn(),
    markOutboxPublished: vi.fn(async () => {}),
    abortUnpublishedChallenge: vi.fn(),
    claimDeliveryPayload: vi.fn(),
    evaluateAndLockAttempt: vi.fn(),
    finalizeChallenge: vi.fn(async () => {}),
    ...overrides,
  };
}

export function otpUow(
  evidenceRepo: OtpVerificationEvidencePort,
  outbox: OtpOutboxPort,
  initial?: OtpChallengeHead,
  now = new Date(),
): VerificationUnitOfWorkPort {
  const heads = new Map<string, OtpChallengeHead>();
  return {
    execute: async (paymentId, fn) =>
      fn({
        evidenceRepo,
        outbox,
        now,
        head: {
          load: async () => heads.get(paymentId) ?? initial ?? null,
          save: async (head) => {
            heads.set(paymentId, head);
          },
        },
      }),
  };
}
