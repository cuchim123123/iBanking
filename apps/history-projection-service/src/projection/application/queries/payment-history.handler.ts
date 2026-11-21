import {
  type HistoryCursor,
  type HistoryFilters,
  type PaymentHistoryReadPort,
} from '../ports/payment-history.dao.port';

export class PaymentHistoryHandler {
  constructor(private readonly payments: PaymentHistoryReadPort) {}

  async execute(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ) {
    const rows = filters
      ? await this.payments.list(payerId, cursor, limit + 1, filters)
      : await this.payments.list(payerId, cursor, limit + 1);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const nextCursor =
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify({ postedAt: last.postedAt, paymentId: last.paymentId }),
          ).toString('base64url')
        : null;
    return { items, nextCursor };
  }
}
