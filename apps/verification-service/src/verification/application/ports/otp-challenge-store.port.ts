export const OTP_CHALLENGE_STORE_PORT = Symbol('OTP_CHALLENGE_STORE_PORT');

export class ChallengeStoreUnavailableError extends Error {
  constructor(
    message: string,
    readonly causeError?: unknown,
  ) {
    super(message);
    this.name = 'ChallengeStoreUnavailableError';
  }
}

export interface ActiveOtpChallengeView {
  readonly fingerprintHex?: string;
  readonly challengeId: string;
  readonly paymentId: string;
  readonly payerId: string;
  readonly expiresAt: Date;
  readonly ttlSeconds: number;
  readonly outboxPending: boolean;
  readonly generation: number;
}

export type CreateActiveChallengeResult =
  | {
      readonly kind: 'CREATED';
      readonly generation: number;
      readonly expiresAt: Date;
      readonly ttlSeconds: number;
    }
  | {
      readonly kind: 'ALREADY_ACTIVE';
      readonly challenge: ActiveOtpChallengeView;
    }
  | { readonly kind: 'CODE_COLLISION' | 'STALE_GENERATION' };

export type ClaimRedisDeliveryResult =
  | {
      readonly kind: 'CLAIMED';
      readonly challengeId: string;
      readonly recipientEmail: string;
      readonly encryptedOtp: Buffer;
      readonly expiresAt: Date;
    }
  | { readonly kind: 'ALREADY_CONSUMED'; readonly expiresAt: Date }
  | { readonly kind: 'SUPERSEDED'; readonly expiresAt: Date }
  | { readonly kind: 'EXPIRED'; readonly payerId: string; readonly expiresAt: Date }
  | { readonly kind: 'LEASE_ACTIVE' }
  | { readonly kind: 'NOT_FOUND' };

export type EvaluateOtpAttemptResult =
  | {
      readonly kind: 'COMMIT_VERIFIED';
      readonly challengeId: string;
      readonly generation: number;
      readonly payerId: string;
      readonly fingerprintHex: string;
      readonly expiresAt: Date;
    }
  | {
      readonly kind: 'COMMIT_LOCKED';
      readonly challengeId: string;
      readonly generation: number;
      readonly payerId: string;
      readonly fingerprintHex: string;
      readonly expiresAt: Date;
    }
  | {
      readonly kind: 'INVALID';
      readonly payerId: string;
      readonly remainingAttempts: number;
    }
  | {
      readonly kind: 'EXPIRED';
      readonly payerId: string;
      readonly expiresAt: Date;
    }
  | { readonly kind: 'IN_FLIGHT' }
  | { readonly kind: 'MISSING' };

export interface CreateActiveChallengeInput {
  readonly challengeId: string;
  readonly paymentId: string;
  readonly payerId: string;
  readonly fingerprintHex: string;
  readonly recipientEmail: string;
  readonly encryptedOtpBase64: string;
  readonly ttlSeconds: number;
  readonly forceReissue: boolean;
  readonly minGeneration?: number;
  readonly generation?: number;
  readonly expectedChallengeId?: string | null;
  readonly nowMs?: number;
}

export interface ClaimRedisDeliveryInput {
  readonly paymentId: string;
  readonly expectedChallengeId?: string;
  readonly leaseDurationMs: number;
  readonly nowMs?: number;
}

export interface EvaluateOtpAttemptInput {
  readonly paymentId: string;
  readonly candidateFingerprintHex: string;
  readonly expectedChallengeId?: string;
  readonly maxAttempts: number;
  readonly verifyIdempotencyKey?: string;
  readonly verifyLeaseMs: number;
  readonly nowMs?: number;
}

/**
 * Ephemeral store port for active OTP challenges, global code uniqueness,
 * verification attempt limits, and encrypted delivery claim leases (implemented by Redis).
 */
export interface OtpChallengeStorePort {
  tryCreateActiveChallenge(input: CreateActiveChallengeInput): Promise<CreateActiveChallengeResult>;
  markOutboxPublished(paymentId: string, challengeId: string): Promise<void>;
  abortUnpublishedChallenge(
    paymentId: string,
    challengeId: string,
    fingerprintHex: string,
  ): Promise<void>;
  claimDeliveryPayload(input: ClaimRedisDeliveryInput): Promise<ClaimRedisDeliveryResult>;
  evaluateAndLockAttempt(input: EvaluateOtpAttemptInput): Promise<EvaluateOtpAttemptResult>;
  finalizeChallenge(paymentId: string, challengeId: string): Promise<void>;
  findActiveByPaymentId(paymentId: string): Promise<ActiveOtpChallengeView | null>;
}
