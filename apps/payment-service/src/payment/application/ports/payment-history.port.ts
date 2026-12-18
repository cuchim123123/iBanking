import type { PaymentStatus } from '../../domain/payment.entity';

export const PAYMENT_HISTORY_PORT = Symbol('PAYMENT_HISTORY_PORT');

export interface ListPaymentHistory {
  payerId: string;
  before: { sortAt: string; paymentId: string } | null;
  limit: number;
  status?: PaymentStatus;
  studentId?: string;
  search?: string;
}

export interface PaymentHistoryRow {
  paymentId: string;
  obligationId: string;
  studentId: string | null;
  beneficiaryName: string | null;
  amountVnd: string;
  status: PaymentStatus;
  sortAt: string;
  otpExpiresAt: string | null;
}

export interface PaymentHistoryPage {
  rows: PaymentHistoryRow[];
  lastSeq: string;
}

export interface PaymentHistoryPort {
  list(query: ListPaymentHistory): Promise<PaymentHistoryPage>;
  findPayerWatermark(payerId: string): Promise<string>;
}
