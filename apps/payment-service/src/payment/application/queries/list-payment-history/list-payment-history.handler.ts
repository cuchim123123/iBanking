import type { PaymentHistoryPort } from '../../ports/payment-history.port';
import type { ListPaymentHistoryQuery } from './list-payment-history.query';

export class ListPaymentHistoryHandler {
  constructor(private readonly history: Pick<PaymentHistoryPort, 'list'>) {}

  execute(query: ListPaymentHistoryQuery) {
    return this.history.list(query);
  }
}
