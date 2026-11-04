import type { ConfirmationReadPort } from '../ports/confirmation.ports';

export class ConfirmationStatusHandler {
  constructor(private readonly confirmations: ConfirmationReadPort) {}

  execute(bankId: string, paymentId: string) {
    return this.confirmations.inquire(bankId, paymentId);
  }
}
