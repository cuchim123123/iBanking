export const OTP_VERIFICATION_PORT = Symbol('OTP_VERIFICATION_PORT');
export const OTP_FINGERPRINT_PORT = Symbol('OTP_FINGERPRINT_PORT');

export type VerificationReply =
  | { result: 'VERIFIED' | 'LOCKED' | 'EXPIRED' | 'INVALID_CODE' | 'ALREADY_CONSUMED' }
  | { result: 'NOT_FOUND'; reissueRequired: boolean };

export interface OtpVerificationPort {
  verifyChallenge(input: {
    paymentId: string;
    otp: string;
    key: string;
    generation: number | null;
  }): Promise<VerificationReply>;
}

export interface OtpFingerprintPort {
  fingerprint(paymentId: string, otp: string): Buffer;
}
