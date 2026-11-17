import type { ReceiptReadPort } from '../../ports/dao/receipt-read.dao.port';
import type { ReceiptMailPort } from '../../ports/external/receipt-mail.port';
import type { SendReceiptCommand } from './send-receipt.command';

export class SendReceiptHandler {
  constructor(
    private readonly receipts: ReceiptReadPort,
    private readonly mail: ReceiptMailPort,
    private readonly onDelivered?: (paymentId: string) => Promise<void>,
  ) {}

  async execute({ paymentId }: SendReceiptCommand): Promise<'done'> {
    const receipt = await this.receipts.findReceiptTarget(paymentId);
    if (!receipt) throw new Error('Receipt work has no successful payment');
    await this.mail.sendReceipt(receipt.email, paymentId, receipt.amount);
    if (this.onDelivered) {
      await this.onDelivered(paymentId);
    }
    return 'done';
  }
}
