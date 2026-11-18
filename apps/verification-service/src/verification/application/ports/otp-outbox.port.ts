export const OTP_OUTBOX_PORT = Symbol('OTP_OUTBOX_PORT');

export interface OtpEmailRequestedEvent {
  readonly paymentId: string;
  readonly payerId: string;
  readonly recipientEmail: string;
  readonly amountVnd: bigint;
  readonly expiresAt: Date;
}

export interface OtpOutboxPort {
  publishOtpEmailRequested(event: OtpEmailRequestedEvent): Promise<void>;
}
