import type { ReceiptMailPort, SettlementPort, UniversitySettlementPort } from '../ports/settlement.ports';

export class SettlementWorkHandler {
  constructor(
    private readonly store: SettlementPort,
    private readonly university: UniversitySettlementPort,
    private readonly mail: ReceiptMailPort,
  ) {}

  async execute(item: { payment_id: string; operation: string }): Promise<'done' | 'waiting' | { retryAfterMs: number }> {
    const id = item.payment_id;
    if (item.operation === 'RECEIPT') {
      const receipt = await this.store.receipt(id);
      if (!receipt) throw new Error('Receipt work has no successful payment');
      await this.mail.sendReceipt(receipt.email, id, receipt.amount);
      return 'done';
    }
    if (item.operation === 'REVALIDATE') {
      const payment = await this.store.awaitingHold(id);
      if (!payment) return 'done';
      const result = await this.university.lookupObligation(payment.obligationId);
      if (result.kind === 'unavailable') throw new Error('University unavailable for revalidation');
      if (result.kind === 'missing') {
        await this.store.failBeforeHold(id, 'INVOICE_NOT_FOUND');
      } else if (result.obligation.status === 'PAID') {
        await this.store.failBeforeHold(id, 'INVOICE_ALREADY_PAID');
      } else if (result.obligation.obligationId !== payment.obligationId ||
          result.obligation.amountVnd !== payment.amountVnd || result.obligation.version !== payment.version) {
        await this.store.failBeforeHold(id, 'OBLIGATION_CHANGED');
      } else {
        await this.store.reserve(id);
      }
      return 'done';
    }

    const dispatch = await this.store.permitDispatch(id);
    if (!dispatch) return 'done';
    const { result: outcome, retryAfterMs } = await this.university.resolve(dispatch);
    if (!outcome || outcome.outcome === 'QUEUED') {
      return retryAfterMs === undefined ? 'waiting' : { retryAfterMs };
    }
    if (!await this.store.apply(outcome, { source: 'INQUIRY', expectedPaymentId: id })) {
      throw new Error('University evidence conflicts with payment');
    }
    return 'done';
  }
}
