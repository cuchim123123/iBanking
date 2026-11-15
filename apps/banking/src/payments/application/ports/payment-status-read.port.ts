export const PAYMENT_STATUS_READ_PORT = Symbol('PAYMENT_STATUS_READ_PORT');

export interface PaymentStatusView {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  status: string;
  createdAt: Date;
  completedAt?: Date;
  failureCode?: string;
  deliveryStatus: string;
  otpExpiresAt: Date;
}

export interface PaymentStatusReadPort {
  find(payerId: string, paymentId: string): Promise<PaymentStatusView | null>;
}
