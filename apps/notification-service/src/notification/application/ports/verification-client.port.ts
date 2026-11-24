import type { ClaimOtpDeliveryResponse } from '@ibanking/contracts';

export const VERIFICATION_CLIENT_PORT = Symbol('VERIFICATION_CLIENT_PORT');

export interface VerificationClientPort {
  claimOtpDelivery(
    paymentId: string,
    expectedChallengeId?: string,
  ): Promise<ClaimOtpDeliveryResponse>;
}
