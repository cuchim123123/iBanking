import type { Payment } from '../../../domain';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import type {
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  TransactionHandle,
} from '../../ports/payment.ports';

export type OtpTransitionOutcome = 'VERIFIED' | 'EXPIRED' | 'LOCKED';

/**
 * Shared application collaborator ensuring synchronous VerifyOtpHandler and asynchronous
 * VerificationEventConsumer apply identical state transitions, saga activation/failure, and outbox events.
 */
export class PaymentOtpTransitionService {
  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    private readonly outbox: PaymentOutboxPort,
  ) {}

  async applyIfPending(
    payment: Payment,
    outcome: OtpTransitionOutcome,
    tx: TransactionHandle,
  ): Promise<boolean> {
    if (payment.status !== 'PENDING_OTP') {
      return false;
    }

    const now = new Date();
    const saga = this.sagaRepository.findByIdForUpdate
      ? await this.sagaRepository.findByIdForUpdate(payment.id, tx)
      : await this.sagaRepository.findById(payment.id, tx);

    if (outcome === 'VERIFIED') {
      payment.markProcessing();
      await this.paymentRepository.update(payment, tx);
      if (saga) {
        saga.activateFromOtp(now);
        await this.sagaRepository.update(saga, tx);
      }
      await this.outbox.append(PaymentOutboxEventFactory.otpVerified(payment, now), tx);
      return true;
    }

    if (outcome === 'EXPIRED') {
      payment.markExpired(now);
      await this.paymentRepository.update(payment, tx);
      if (saga) {
        saga.fail('OTP_EXPIRED', now);
        await this.sagaRepository.update(saga, tx);
      }
      await this.outbox.append(PaymentOutboxEventFactory.expired(payment, now), tx);
      return true;
    }

    payment.markFailed('OTP_ATTEMPTS_EXCEEDED', now);
    await this.paymentRepository.update(payment, tx);
    if (saga) {
      saga.fail('OTP_ATTEMPTS_EXCEEDED', now);
      await this.sagaRepository.update(saga, tx);
    }
    await this.outbox.append(
      PaymentOutboxEventFactory.failed(payment, 'OTP_ATTEMPTS_EXCEEDED', false, now),
      tx,
    );
    return true;
  }
}
