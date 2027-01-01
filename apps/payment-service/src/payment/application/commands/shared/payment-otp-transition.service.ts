import type { OtpDecision, OtpEvidence } from '../../../domain';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import type {
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  TransactionHandle,
} from '../../ports/payment.ports';

export class PaymentOtpTransitionService {
  constructor(
    private readonly payments: Pick<PaymentRepositoryPort, 'findByIdForUpdate' | 'update'>,
    private readonly sagas: Required<
      Pick<PaymentSagaRepositoryPort, 'findByIdForUpdate' | 'update'>
    >,
    private readonly outbox: PaymentOutboxPort,
    private readonly now: (tx: TransactionHandle) => Promise<Date> | Date,
  ) {}

  async apply(
    paymentId: string,
    payerId: string,
    evidence: OtpEvidence,
    tx: TransactionHandle,
  ): Promise<OtpDecision | 'NOT_FOUND'> {
    const payment = await this.payments.findByIdForUpdate(paymentId, tx);
    if (!payment) return 'NOT_FOUND';
    const now = await this.now(tx);
    const decision = payment.applyOtpEvidence(payerId, evidence, now);
    if (
      decision !== 'ACTIVATED' &&
      decision !== 'OTP_EXPIRED' &&
      decision !== 'OTP_ATTEMPTS_EXCEEDED'
    )
      return decision;
    const saga = await this.sagas.findByIdForUpdate(payment.id, tx);
    if (!saga) throw new Error('Missing saga for pending OTP payment');
    if (decision === 'ACTIVATED') saga.activateFromOtp(now);
    else saga.fail(decision, now);
    await this.payments.update(payment, tx);
    await this.sagas.update(saga, tx);
    const event =
      decision === 'ACTIVATED'
        ? PaymentOutboxEventFactory.otpVerified(payment, now)
        : decision === 'OTP_EXPIRED'
          ? PaymentOutboxEventFactory.expired(payment, now)
          : PaymentOutboxEventFactory.failed(payment, decision, false, now);
    await this.outbox.append(event, tx);
    return decision;
  }
}
