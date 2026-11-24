import {
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type SagaWakeUpPort,
  type UniversityInboxPort,
} from '../../ports/payment.ports';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import { PaymentSagaOrchestrator } from '../../saga/payment-saga.orchestrator';
import { SagaCommandDispatcher } from '../../saga/saga-command.dispatcher';
import type { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';

export class ReceiveUniversityOutcomeHandler {
  private readonly logger = {
    log: (msg: string) => console.info(`[ReceiveUniversityOutcomeHandler] ${msg}`),
    warn: (msg: string) => console.warn(`[ReceiveUniversityOutcomeHandler] ${msg}`),
    error: (msg: string) => console.error(`[ReceiveUniversityOutcomeHandler] ${msg}`),
  };

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly universityInbox: UniversityInboxPort,
    private readonly orchestrator: PaymentSagaOrchestrator,
    private readonly partnerBankId: string,
    private readonly commandDispatcher?: SagaCommandDispatcher,
    private readonly sagaWakeUp?: SagaWakeUpPort,
    private readonly outbox?: PaymentOutboxPort,
  ) {}

  async execute({ callback }: ReceiveUniversityOutcomeCommand): Promise<boolean> {
    const { eventId, result } = callback;

    if (result.bankId !== this.partnerBankId) {
      this.logger.warn(
        `University callback rejected: bankId mismatch (${result.bankId} !== ${this.partnerBankId})`,
      );
      return false;
    }

    const paymentId = result.paymentId.toLowerCase();
    let shouldWakeGeneral = false;

    const accepted = await this.uow.transaction(async (tx) => {
      // 1. Lock Payment FIRST and validate existence, fingerprint, and status BEFORE writing university_inbox (F-10 / D2)
      const payment = await this.paymentRepository.findByIdForUpdate(paymentId, tx);
      if (!payment) {
        this.logger.warn(`University callback rejected: Payment ${paymentId} not found`);
        return false;
      }

      if (!payment.matchesRequestFingerprint(result.requestFingerprint)) {
        this.logger.warn(
          `University callback rejected: fingerprint mismatch for Payment ${paymentId}`,
        );
        return false;
      }

      if (!payment.canReceiveUniversityCallback()) {
        this.logger.warn(
          `University callback rejected: Payment ${paymentId} is in pre-dispatch status ${payment.status}`,
        );
        return false;
      }

      // 2. Transactional Inbox Deduplication ONLY after validation succeeds
      const isNew = await this.universityInbox.recordIfNew(eventId, paymentId, result, tx);
      if (!isNew) {
        this.logger.log(`Duplicate University callback ignored for event ${eventId}`);
        return true;
      }

      if (payment.isTerminal()) {
        return true;
      }

      const saga = this.sagaRepository.findByIdForUpdate
        ? await this.sagaRepository.findByIdForUpdate(paymentId, tx)
        : await this.sagaRepository.findById(paymentId, tx);
      if (!saga || saga.status === 'COMPLETED' || saga.status === 'FAILED') {
        return true;
      }

      // Guard COMPENSATING status (F-10 / D2)
      if (saga.status === 'COMPENSATING') {
        if (result.outcome === 'REJECTED' || result.outcome === 'CLOSED') {
          this.logger.log(
            `Saga ${paymentId} already COMPENSATING; ignoring duplicate ${result.outcome} callback`,
          );
          return true;
        }
        this.logger.error(
          `CRITICAL ANOMALY: Received ACCEPTED callback for payment ${paymentId} while saga is COMPENSATING`,
        );
        return false;
      }

      // If saga already reached CAPTURE_ACCOUNT or beyond, ignore redundant callback
      if (saga.isPostPointOfNoReturn()) {
        this.logger.log(
          `Saga ${paymentId} already at ${saga.currentStep}, ignoring duplicate callback`,
        );
        return true;
      }

      if (result.outcome === 'ACCEPTED') {
        if (payment.status === 'AWAITING_UNIVERSITY') {
          payment.confirmUniversity(result);
          await this.paymentRepository.update(payment, tx);
          if (this.outbox) {
            await this.outbox.append(
              PaymentOutboxEventFactory.universityConfirmed(payment, result.settlementId),
              tx,
            );
          }
        }
        if (this.commandDispatcher) {
          saga.transitionTo('AWAITING_CAPTURE_REPLY', { outcome: result });
          await this.commandDispatcher.dispatchCaptureFunds(payment, saga, tx);
        } else {
          saga.transitionTo('CAPTURE_ACCOUNT', { outcome: result });
        }
        await this.sagaRepository.update(saga, tx);
      } else {
        const reason = result.code ?? 'UNIVERSITY_DECLINED';
        saga.markCompensating(reason);
        if (this.commandDispatcher) {
          saga.transitionTo('AWAITING_RELEASE_REPLY');
          await this.commandDispatcher.dispatchReleaseFunds(payment, saga, reason, tx);
        }
        await this.sagaRepository.update(saga, tx);
      }

      if (!this.commandDispatcher) {
        shouldWakeGeneral = true;
      }

      return true;
    });

    if (accepted && shouldWakeGeneral) {
      if (this.sagaWakeUp) {
        this.sagaWakeUp.notifyRunnable('general', paymentId);
      } else {
        void this.orchestrator.executeStep(paymentId).catch(() => {});
      }
    }

    return accepted;
  }
}
