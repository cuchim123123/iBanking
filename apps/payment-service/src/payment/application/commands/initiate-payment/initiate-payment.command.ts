export class InitiatePaymentCommand {
  constructor(
    public readonly data: {
      payerId: string;
      key: string;
      invoiceId: string;
      studentId: string;
      termsVersion: string;
    },
  ) {}
}

export interface Pending {
  paymentId: string;
  status: 'PENDING_OTP';
  amountVnd: string;
  recipientEmail: string;
  expiresAt: string;
}

export type PaymentError =
  | 'INVALID_TERMS_VERSION'
  | 'INVOICE_NOT_FOUND'
  | 'WALLET_NOT_FOUND'
  | 'INVOICE_ALREADY_PAID'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'INSUFFICIENT_FUNDS'
  | 'RATE_LIMITED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'PAYMENT_NOT_FOUND'
  | 'PAYMENT_ALREADY_FINALIZED'
  | 'OTP_INVALID'
  | 'OTP_EXPIRED'
  | 'OTP_REISSUE_REQUIRED'
  | 'OTP_ATTEMPTS_EXCEEDED';

export interface Failure {
  error: PaymentError;
}
