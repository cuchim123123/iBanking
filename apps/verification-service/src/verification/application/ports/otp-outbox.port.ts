export const OTP_OUTBOX_PORT = Symbol('OTP_OUTBOX_PORT');

export interface OtpEmailRequestedEvent {
  readonly challengeId?: string;
  readonly generation?: number;
  readonly paymentId: string;
  readonly payerId: string;
  readonly recipientEmail: string;
  readonly amountVnd: bigint;
  readonly expiresAt: Date;
}

export interface OtpVerifiedOutboxEvent {
  readonly paymentId: string;
  readonly payerId: string;
  readonly verifyIdempotencyKey?: string;
}

export interface OtpFailedOutboxEvent {
  readonly paymentId: string;
  readonly payerId: string;
  readonly reason: 'EXPIRED' | 'LOCKED';
}

export interface OtpOutboxPort {
  publishOtpEmailRequested(event: OtpEmailRequestedEvent): Promise<void>;
  publishOtpVerified?(event: OtpVerifiedOutboxEvent): Promise<void>;
  publishOtpFailed?(event: OtpFailedOutboxEvent): Promise<void>;
}
