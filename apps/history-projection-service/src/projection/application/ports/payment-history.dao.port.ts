import type {
  PaymentReadEnrichment,
  ReceiptDeliveryStatus,
  StoredPaymentStatus,
} from './payment-read-views';

export type HistoryCursor = { postedAt: string; paymentId: string };
export type HistoryStatusFilter = StoredPaymentStatus;

export interface HistoryFilters {
  mssv?: string;
  status?: HistoryStatusFilter;
  q?: string;
  searchScope?: 'payment' | 'profile';
}

export interface HistoryEntry extends PaymentReadEnrichment {
  paymentId: string;
  invoiceId: string;
  amountVnd: string;
  postedAt: string;
  status?: StoredPaymentStatus;
  receiptDeliveryStatus?: ReceiptDeliveryStatus | null;
}

export const PAYMENT_HISTORY_READ_PORT = Symbol('PAYMENT_HISTORY_READ_PORT');

export interface PaymentHistoryReadPort {
  list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]>;
}

export interface PaymentHistoryProjectionPort extends PaymentHistoryReadPort {
  findEntries(payerId: string, paymentIds: string[]): Promise<HistoryEntry[]>;
}
