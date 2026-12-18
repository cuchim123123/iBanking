export const OTP_VERIFICATION_EVIDENCE_PORT = Symbol('OTP_VERIFICATION_EVIDENCE_PORT');

export interface OtpChallengeIdentity {
  readonly challengeId: string;
  readonly generation: number;
}

export type DurableVerificationStatus = 'CONSUMED' | 'LOCKED';

export interface OtpVerificationRecord {
  readonly paymentId: string;
  readonly status: DurableVerificationStatus;
  readonly codeHash: Buffer;
  readonly result: string;
  readonly verifyIdempotencyKey: string | null;
  readonly verifiedAt: Date;
  readonly challenge?: OtpChallengeIdentity;
}

export interface RecordVerificationOutcome {
  readonly inserted: boolean;
  readonly record: OtpVerificationRecord;
}

/**
 * Durable verification evidence repository (PostgreSQL `otp_verifications`).
 * Ensures Redis restarts or data loss can never allow replay of verified or locked payments.
 */
export interface OtpVerificationEvidencePort {
  findByPaymentId(paymentId: string): Promise<OtpVerificationRecord | null>;
  recordVerified(input: {
    paymentId: string;
    codeHash: Buffer;
    result?: string;
    verifyIdempotencyKey?: string;
    challenge?: OtpChallengeIdentity;
  }): Promise<RecordVerificationOutcome>;
  recordLocked(
    paymentId: string,
    result: string,
    challenge?: OtpChallengeIdentity,
  ): Promise<RecordVerificationOutcome>;
}
