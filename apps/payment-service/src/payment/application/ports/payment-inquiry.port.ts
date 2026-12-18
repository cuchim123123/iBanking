import type { PaymentStatus } from '../../domain/payment.entity';

export const PAYMENT_INQUIRY_PORT = Symbol('PAYMENT_INQUIRY_PORT');

export interface PaymentInquiry {
  paymentId: string;
  payerId: string;
  accountId: string;
  obligationId: string;
  studentId: string | null;
  amountVnd: string;
  status: PaymentStatus;
  failureCode: string | null;
  version: number;
  createdAt: string;
  completedAt: string | null;
  otpExpiresAt: string | null;
  termsVersion: string;
  recipientEmail: string;
}

export interface PaymentTimelineInquiry {
  paymentId: string;
  status: PaymentStatus;
  steps: { stepName: string; status: string; executedAt: string }[];
}

export interface PaymentInquiryPort {
  findPayment(paymentId: string, payerId?: string): Promise<PaymentInquiry | null>;
  findTimeline(paymentId: string, payerId?: string): Promise<PaymentTimelineInquiry | null>;
}
