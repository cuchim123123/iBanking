export interface ClaimOtpDeliveryCommand {
  paymentId: string;
  expectedChallengeId?: string;
  leaseDurationMs?: number;
}

export type ClaimOtpDeliveryOutput =
  | {
      readonly result: 'SUCCESS';
      readonly otpCode: string;
      readonly recipientEmail: string;
      readonly expiresAtIso: string;
    }
  | {
      readonly result: 'NOT_FOUND' | 'EXPIRED' | 'ALREADY_CONSUMED';
      readonly expiresAtIso: string;
    };
