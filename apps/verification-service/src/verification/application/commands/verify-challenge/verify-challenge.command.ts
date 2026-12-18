export interface VerifyChallengeCommand {
  paymentId: string;
  otpCode: string;
  verifyIdempotencyKey?: string;
  expectedGeneration?: number;
  maxAttempts?: number;
}

export interface VerifyChallengeOutput {
  result: 'SUCCESS' | 'ALREADY_CONSUMED' | 'INVALID_CODE' | 'EXPIRED' | 'LOCKED' | 'NOT_FOUND';
  remainingAttempts: number;
  reissueRequired?: boolean;
}
