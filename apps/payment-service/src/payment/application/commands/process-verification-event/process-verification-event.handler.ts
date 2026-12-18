import type { VerificationEventEnvelope } from '@ibanking/contracts';
import type {
  ConsumerInboxPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  SagaWakeUpPort,
  TransactionHandle,
} from '../../ports/payment.ports';
import type { PaymentSagaRunner } from '../../saga/payment-saga.runner';
import {
  PaymentOtpTransitionService,
  type OtpTransitionOutcome,
} from '../shared/payment-otp-transition.service';

const VERIFICATION_CONSUMER_NAME = 'payment-verification-event-consumer';

/**
 * Application handler for asynchronous verification events from Kafka.
 * Ensures race-safe convergence with synchronous VerifyOtpHandler via row locks + consumer inbox.
 */
export class ProcessVerificationEventHandler {
  private readonly logger = {
    debug: (msg: string) => console.debug(`[ProcessVerificationEventHandler] ${msg}`),
  };
  private readonly otpTransitions: PaymentOtpTransitionService;

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    sagaRepository: PaymentSagaRepositoryPort,
    outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly inbox: ConsumerInboxPort,
    private readonly sagaRunner?: PaymentSagaRunner,
    private readonly sagaWakeUp?: SagaWakeUpPort,
  ) {
    this.otpTransitions = new PaymentOtpTransitionService(
      paymentRepository,
      sagaRepository,
      outbox,
    );
  }

  async execute(event: VerificationEventEnvelope): Promise<boolean> {
    this.logger.debug(
      `Handling verification event ${event.eventId} (${event.eventType}) for payment ${event.payload.paymentId}`,
    );

    let activated = false;

    await this.uow.transaction(async (tx: TransactionHandle) => {
      const isNew = await this.inbox.recordIfNew(
        VERIFICATION_CONSUMER_NAME,
        event.eventId,
        event.eventType,
        tx,
      );
      if (!isNew) {
        this.logger.debug(
          `Verification event ${event.eventId} already processed in consumer_inbox`,
        );
        return;
      }

      const paymentId = event.payload.paymentId.toLowerCase();
      const payment = await this.paymentRepository.findByIdForUpdate(paymentId, tx);

      if (!payment) {
        // InitiatePayment commits the payment row before OTP issuance; a missing payment row
        // indicates an orphaned or purged synthetic event. Record in consumer_inbox and ack
        // so the partition is never permanently stalled by a poison-pill retry loop.
        console.warn(
          `[ProcessVerificationEventHandler] Payment ${paymentId} not found for verification event ${event.eventId}; ignoring to prevent partition poison-pill`,
        );
        return;
      }

      const outcome = this.resolveOutcome(event);
      if (!outcome) {
        return;
      }

      const transitioned = await this.otpTransitions.applyIfPending(payment, outcome, tx);
      if (!transitioned) {
        this.logger.debug(
          `Payment ${paymentId} is already in status ${payment.status}; verification event ${event.eventId} is a race-safe no-op`,
        );
        return;
      }

      if (outcome === 'VERIFIED') {
        activated = true;
      }
    });

    if (activated) {
      if (this.sagaWakeUp) {
        this.sagaWakeUp.notifyRunnable('general', event.payload.paymentId.toLowerCase());
      } else {
        this.sagaRunner?.wakeUp('general');
      }
    }

    return true;
  }

  private resolveOutcome(event: VerificationEventEnvelope): OtpTransitionOutcome | null {
    if (event.eventType === 'banking.verification.otp-verified.v1') {
      return 'VERIFIED';
    }
    if (event.eventType === 'banking.verification.otp-failed.v1') {
      // Legacy expiry messages lack durable proof and may arrive after a replacement.
      return event.payload.reason === 'OTP_EXPIRED' ? null : 'LOCKED';
    }
    return null;
  }
}
