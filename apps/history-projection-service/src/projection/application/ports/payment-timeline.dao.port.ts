import type {
  OtpDeliveryStatus,
  PaymentReadEnrichment,
  ReceiptDeliveryStatus,
  StoredPaymentStatus,
} from './payment-read-views';

export interface PaymentTimelineView extends PaymentReadEnrichment {
  paymentId: string;
  invoiceId: string;
  studentId?: string;
  amountVnd: string;
  status: StoredPaymentStatus;
  deliveryStatus: OtpDeliveryStatus;
  receiptStatus: ReceiptDeliveryStatus;
  steps: { stepType: string; title: string; detail: string; occurredAt: string }[];
}

export const PAYMENT_TIMELINE_READ_PORT = Symbol('PAYMENT_TIMELINE_READ_PORT');

export interface PaymentTimelineReadPort {
  findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineView | null>;
}
