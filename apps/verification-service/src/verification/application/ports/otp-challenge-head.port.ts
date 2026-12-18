import type { OtpChallengeIdentity } from './otp-verification-evidence.port';

export interface OtpChallengeHead extends OtpChallengeIdentity {
  readonly expiresAt: Date;
  readonly fingerprintHex?: string;
  readonly priorCodes?: readonly { fingerprintHex: string; expiresAtMs: number }[];
  readonly issueKey?: string;
}

export interface OtpChallengeHeadPort {
  load(): Promise<OtpChallengeHead | null>;
  save(head: OtpChallengeHead): Promise<void>;
}
