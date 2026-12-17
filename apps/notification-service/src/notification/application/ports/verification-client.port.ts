export const VERIFICATION_CLIENT_PORT = Symbol('VERIFICATION_CLIENT_PORT');

export type OtpDeliveryClaim =
  | { readonly kind: 'READY'; readonly otpCode: string; readonly recipientEmail: string }
  | { readonly kind: 'INACTIVE' | 'NOT_FOUND' | 'INVALID' };

export interface VerificationClientPort {
  claimOtpDelivery(paymentId: string, expectedChallengeId?: string): Promise<OtpDeliveryClaim>;
}
