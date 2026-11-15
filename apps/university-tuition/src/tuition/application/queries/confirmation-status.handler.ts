import type { ConfirmationReadPort } from '../ports/dao/confirmation-read.dao.port';

export class ConfirmationStatusHandler {
  constructor(private readonly confirmations: ConfirmationReadPort) {}

  execute(bankId: string, paymentId: string) {
    return this.confirmations.inquire(bankId, paymentId);
  }
}
