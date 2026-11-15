export type HistoryCursor = { postedAt: string; paymentId: string };
export type HistoryEntry = HistoryCursor & { invoiceId: string; amountVnd: string };

export const PAYMENT_HISTORY_READ_PORT = Symbol('PAYMENT_HISTORY_READ_PORT');

export interface PaymentHistoryReadPort {
  list(payerId: string, cursor: HistoryCursor | null, limit: number): Promise<HistoryEntry[]>;
}
