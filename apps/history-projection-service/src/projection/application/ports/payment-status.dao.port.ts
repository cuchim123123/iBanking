export interface PaymentStatusView {
  readonly paymentId: string;
  readonly invoiceId: string;
  readonly amountVnd: string;
  readonly status: 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  readonly createdAt: Date;
  readonly completedAt?: Date;
  readonly failureCode?: string;
  readonly deliveryStatus: string;
  readonly otpExpiresAt: Date | null;
}

export const PAYMENT_STATUS_READ_PORT = Symbol('PAYMENT_STATUS_READ_PORT');

export interface PaymentStatusReadPort {
  find(payerId: string, paymentId: string): Promise<PaymentStatusView | null>;
}
