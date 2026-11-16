export const EMAIL_DELIVERY_TRACKING_PORT = Symbol('EMAIL_DELIVERY_TRACKING_PORT');

export type EmailJobKind = 'OTP_EMAIL' | 'RECEIPT_EMAIL';

/**
 * Coordinates durable idempotency (`email_deliveries`), attempt tracking,
 * and Kafka delivery-status events (`banking.email.delivery-recorded.v1`) for async notification jobs.
 */
export interface EmailDeliveryTrackingPort {
  isTerminallyHandled(kind: EmailJobKind, paymentId: string): Promise<boolean>;

  recordOtpAttemptFailure(params: {
    paymentId: string;
    attempt: number;
    status: 'FAILED' | 'UNKNOWN';
    lastError: string;
  }): Promise<void>;

  recordOtpExhaustedDlq(params: {
    paymentId: string;
    attempt: number;
    lastError: string;
  }): Promise<void>;

  recordOtpCompleted(params: {
    paymentId: string;
    attempt: number;
    status: 'ACCEPTED_BY_SMTP' | 'SKIPPED_EXPIRED';
    lastError?: string;
  }): Promise<void>;

  recordReceiptOutcome(params: {
    paymentId: string;
    payerId: string;
    attempt: number;
    status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'DLQ';
    lastError?: string;
    emitDeliveryEvent: boolean;
  }): Promise<void>;
}
