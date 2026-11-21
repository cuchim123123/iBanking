import type { OtpChallenge } from '../../domain/entities/otp-challenge.entity';

export const OTP_CHALLENGE_REPOSITORY_PORT = Symbol('OTP_CHALLENGE_REPOSITORY_PORT');

export interface OtpVerificationRecord {
  paymentId: string;
  codeHash: Buffer;
  result: string;
  verifyIdempotencyKey?: string | null;
  verifiedAt: Date;
}

export interface OtpChallengeRepositoryPort {
  findByPaymentId(paymentId: string): Promise<OtpChallenge | null>;
  save(challenge: OtpChallenge): Promise<void>;
  expireStaleActiveByFingerprint?(fingerprint: Buffer): Promise<void>;
  recordVerification(
    paymentId: string,
    codeHash: Buffer,
    result: string,
    verifyIdempotencyKey?: string,
  ): Promise<void>;
  getVerification(paymentId: string): Promise<OtpVerificationRecord | null>;
}
