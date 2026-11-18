import type { ConsolidatedHistoryEntry } from '@ibanking/contracts';

export type HistoryCursor = { postedAt: string; paymentId: string };
export type HistoryStatusFilter =
  'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export interface HistoryFilters {
  mssv?: string;
  status?: HistoryStatusFilter;
  q?: string;
}

export type HistoryEntry = ConsolidatedHistoryEntry;

export const PAYMENT_HISTORY_READ_PORT = Symbol('PAYMENT_HISTORY_READ_PORT');

export interface PaymentHistoryReadPort {
  list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]>;
}
