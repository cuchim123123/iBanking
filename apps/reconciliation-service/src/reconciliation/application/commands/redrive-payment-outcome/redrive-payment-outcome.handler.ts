import type { PaymentRecoveryPort } from '../../ports/clients/payment-recovery.port';
import type { ReconciliationAuditRepositoryPort } from '../../ports/repositories/reconciliation-audit.repository.port';
import type { RedrivePaymentOutcomeCommand } from './redrive-payment-outcome.command';

export class RedriveRequestConflict extends Error {}

export class RedrivePaymentOutcomeHandler {
  constructor(
    private readonly audit: Pick<ReconciliationAuditRepositoryPort, 'admitPaymentRedrive'>,
    private readonly payment: PaymentRecoveryPort,
    private readonly now: () => Date,
  ) {}

  async execute({ requestId, paymentId, actor, reason }: RedrivePaymentOutcomeCommand) {
    const admissible = await this.audit.admitPaymentRedrive({
      id: requestId,
      workId: paymentId,
      actor,
      reason,
      recordedAt: this.now(),
    });
    if (!admissible)
      throw new RedriveRequestConflict('Redrive request ID belongs to different work');
    const outcome = await this.payment.recover(paymentId, { kind: 'OPERATOR' });
    return { redriveId: requestId, outcome };
  }
}
