export type OtpDecision = 'EXPIRED' | 'VALID' | 'INVALID' | 'LOCKED';

export function evaluateOtp(input: {
  now: Date;
  expiresAt: Date;
  matches: boolean;
  failedAttempts: number;
  attemptLimit: number;
}): OtpDecision {
  if (input.now >= input.expiresAt) return 'EXPIRED';
  if (input.matches) return 'VALID';
  return input.failedAttempts + 1 >= input.attemptLimit ? 'LOCKED' : 'INVALID';
}
