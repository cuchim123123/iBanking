import type { ReceiptMailPort, SettlementPort } from '../../ports/settlement.ports';
import type { SendReceiptCommand } from './send-receipt.command';

export class SendReceiptHandler {
  constructor(private readonly store: Pick<SettlementPort, 'receipt'>, private readonly mail: ReceiptMailPort) {}

  async execute({ paymentId }: SendReceiptCommand): Promise<'done'> {
    const receipt = await this.store.receipt(paymentId);
    if (!receipt) throw new Error('Receipt work has no successful payment');
    await this.mail.sendReceipt(receipt.email, paymentId, receipt.amount);
    return 'done';
  }
}
