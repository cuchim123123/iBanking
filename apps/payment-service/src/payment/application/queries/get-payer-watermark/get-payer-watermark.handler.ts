import type { PaymentHistoryPort } from '../../ports/payment-history.port';
import type { GetPayerWatermarkQuery } from './get-payer-watermark.query';

export class GetPayerWatermarkHandler {
  constructor(private readonly history: Pick<PaymentHistoryPort, 'findPayerWatermark'>) {}

  execute({ payerId }: GetPayerWatermarkQuery) {
    return this.history.findPayerWatermark(payerId);
  }
}
