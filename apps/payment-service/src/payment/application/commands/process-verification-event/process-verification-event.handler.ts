import type {
  ConsumerInboxPort,
  PaymentUnitOfWorkPort,
  SagaWakeUpPort,
} from '../../ports/payment.ports';
import type { PaymentOtpTransitionService } from '../shared/payment-otp-transition.service';
import type { ProcessVerificationEventCommand } from './process-verification-event.command';

const VERIFICATION_CONSUMER_NAME = 'payment-verification-event-consumer';

export class ProcessVerificationEventHandler {
  constructor(
    private readonly transitions: PaymentOtpTransitionService,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly inbox: ConsumerInboxPort,
    private readonly wake: SagaWakeUpPort,
  ) {}

  async execute({
    eventId,
    eventType,
    paymentId,
    payerId,
    outcome,
  }: ProcessVerificationEventCommand) {
    const decision = await this.uow.transaction(async (tx) => {
      const fresh = await this.inbox.recordIfNew(
        VERIFICATION_CONSUMER_NAME,
        eventId,
        eventType,
        tx,
      );
      if (!fresh || outcome === 'LEGACY_EXPIRY') return;
      return this.transitions.apply(paymentId, payerId, outcome, tx);
    });
    if (decision === 'ACTIVATED') this.wake.notifyRunnable('general', paymentId);
    return decision;
  }
}
