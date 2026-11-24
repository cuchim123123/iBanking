export const OTP_DELIVERY_PAYLOAD_PORT = Symbol('OTP_DELIVERY_PAYLOAD_PORT');

export interface StoredDeliveryPayload {
  readonly recipientEmail: string;
  readonly encryptedOtp: Buffer;
  readonly expiresAt: Date;
}

export interface OtpDeliveryPayloadPort {
  saveDeliveryPayload(
    paymentId: string,
    recipientEmail: string,
    encryptedOtp: Buffer,
    expiresAt: Date,
  ): Promise<void>;

  claimDeliveryPayload(
    paymentId: string,
    leaseDurationMs?: number,
  ): Promise<StoredDeliveryPayload | null>;
  scrubDeliveryPayload?(paymentId: string): Promise<void>;
}
