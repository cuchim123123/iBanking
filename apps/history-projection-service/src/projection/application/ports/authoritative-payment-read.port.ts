import type { HistoryCursor, HistoryEntry, HistoryFilters } from './payment-history.dao.port';

export interface AuthoritativeHistoryPage {
  rows: HistoryEntry[];
  lastSeq: bigint;
}

export interface AuthoritativeHistoryReadPort {
  listWithWatermark(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: Omit<HistoryFilters, 'searchScope'>,
  ): Promise<AuthoritativeHistoryPage>;
}

export interface AuthoritativeWatermarkReadPort {
  findLastSeq(payerId: string): Promise<bigint>;
}

export class PaymentReadUnavailable extends Error {}
export class ProfileSearchUnavailable extends PaymentReadUnavailable {}
