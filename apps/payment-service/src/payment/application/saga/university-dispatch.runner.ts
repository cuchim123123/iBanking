import type { Submission } from '@ibanking/contracts/settlement';
import {
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../ports/payment.ports';
import {
  type UniversityGatewayPort,
  type UniversitySettlementDecision,
} from '../ports/university-gateway.port';
import { PaymentOutboxEventFactory } from '../events/payment-outbox-event.factory';
import { SagaCommandDispatcher } from './saga-command.dispatcher';
import { StaleWorkerError, type Payment, type PaymentSaga } from '../../domain';

export class UniversityDispatchRunner {
  private readonly logger = {
    warn: (msg: string) => console.warn(`[UniversityDispatchRunner] ${msg}`),
  };

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly universityGateway: UniversityGatewayPort,
    private readonly commandDispatcher: SagaCommandDispatcher,
    private readonly tuitionWindowSeconds: number = 900,
    private readonly maxAttempts: number = 20,
    private readonly outbox?: PaymentOutboxPort,
  ) {}

  async dispatchSaga(saga: PaymentSaga): Promise<boolean> {
    try {
      if (saga.currentStep === 'DISPATCH_UNIVERSITY') {
        return await this.executeDispatch(saga);
      }
      if (saga.currentStep === 'AWAIT_UNIVERSITY') {
        return await this.executeAwait(saga);
      }
      return false;
    } catch (err) {
      if (err instanceof StaleWorkerError || (err as Error).message.includes('Stale worker')) {
        this.logger.warn(
          `Ignoring stale worker update on saga ${saga.id}: ${(err as Error).message}`,
        );
        return false;
      }
      throw err;
    }
  }

  private async executeDispatch(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) {
      if (saga.heldClaimToken) {
        await this.uow
          .transaction(async (client) => {
            saga.releaseLease();
            await this.sagaRepository.update(saga, client);
          })
          .catch(() => undefined);
      }
      return false;
    }

    const acceptUntil =
      payment.acceptUntil ?? new Date(Date.now() + this.tuitionWindowSeconds * 1000);
    const persistedEnvelope = payment.requestEnvelope as Submission | null;

    let decision: UniversitySettlementDecision;
    try {
      decision = await this.universityGateway.submitTuitionSettlement({
        paymentId: payment.id,
        obligationId: payment.obligationId,
        obligationVersion: payment.obligationVersion,
        amountVnd: payment.amountVnd,
        acceptUntil,
        ...(persistedEnvelope ? { requestEnvelope: persistedEnvelope } : {}),
      });
    } catch (err) {
      this.logger.warn(
        `University dispatch error for payment ${payment.id}: ${(err as Error).message}`,
      );
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAIT_UNIVERSITY', { error: (err as Error).message });
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (decision.outcome === 'PENDING_ASYNC') {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAIT_UNIVERSITY', { decision });
        saga.scheduleRetry(2000);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    return this.applyTerminalDecision(payment, saga, decision, 'UNIVERSITY_DECLINED');
  }

  private async executeAwait(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) {
      if (saga.heldClaimToken) {
        await this.uow
          .transaction(async (client) => {
            saga.releaseLease();
            await this.sagaRepository.update(saga, client);
          })
          .catch(() => undefined);
      }
      return false;
    }

    const persistedEnvelope = payment.requestEnvelope as Submission | null;

    let decision: UniversitySettlementDecision | null;
    try {
      decision = await this.universityGateway.inquireTuitionSettlement(payment.id);
    } catch (err) {
      this.logger.warn(
        `University inquiry error for payment ${payment.id}: ${(err as Error).message}`,
      );
      await this.uow.transaction(async (client) => {
        if (saga.attempts >= this.maxAttempts && payment.isAcceptWindowExpired()) {
          saga.markStalled(`UNIVERSITY_UNAVAILABLE:${(err as Error).message.slice(0, 100)}`);
        } else {
          saga.scheduleRetry(2000);
        }
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    const isDue = payment.isAcceptWindowExpired();

    // If University returned 404 (!decision) before acceptUntil (e.g. initial submit timed out before reaching University),
    // resubmit the exact persisted immutable requestEnvelope rather than idling until window expiry (F-11 / D3).
    if (!decision && !isDue) {
      try {
        decision = await this.universityGateway.submitTuitionSettlement({
          paymentId: payment.id,
          obligationId: payment.obligationId,
          obligationVersion: payment.obligationVersion,
          amountVnd: payment.amountVnd,
          acceptUntil:
            payment.acceptUntil ?? new Date(Date.now() + this.tuitionWindowSeconds * 1000),
          ...(persistedEnvelope ? { requestEnvelope: persistedEnvelope } : {}),
        });
      } catch (err) {
        this.logger.warn(
          `University resubmit error during AWAIT_UNIVERSITY for payment ${payment.id}: ${(err as Error).message}`,
        );
      }
    }

    if (!decision || decision.outcome === 'PENDING_ASYNC') {
      if (isDue) {
        try {
          const closureDecision = await this.universityGateway.closeTuitionSettlement({
            paymentId: payment.id,
            obligationId: payment.obligationId,
            obligationVersion: payment.obligationVersion,
            amountVnd: payment.amountVnd,
            acceptUntil: payment.acceptUntil ?? new Date(),
            ...(persistedEnvelope ? { requestEnvelope: persistedEnvelope } : {}),
          });

          if (closureDecision.outcome !== 'PENDING_ASYNC') {
            return this.applyTerminalDecision(payment, saga, closureDecision, 'SETTLEMENT_CLOSED');
          }
        } catch (err) {
          this.logger.warn(`University closure error: ${(err as Error).message}`);
        }
      }

      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(2000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    return this.applyTerminalDecision(payment, saga, decision, 'UNIVERSITY_DECLINED');
  }

  private async applyTerminalDecision(
    payment: Payment,
    saga: PaymentSaga,
    decision: UniversitySettlementDecision,
    declineFallback: string,
  ): Promise<boolean> {
    if (decision.outcome === 'CONFIRMED') {
      await this.uow.transaction(async (client) => {
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(payment.id, client)) ?? payment;
        if (lockedPayment.status === 'AWAITING_UNIVERSITY') {
          lockedPayment.confirmUniversity(decision);
          await this.paymentRepository.update(lockedPayment, client);
          if (this.outbox) {
            await this.outbox.append(
              PaymentOutboxEventFactory.universityConfirmed(lockedPayment, decision.settlementId),
              client,
            );
          }
        }
        saga.transitionTo('AWAITING_CAPTURE_REPLY', { decision });
        await this.commandDispatcher.dispatchCaptureFunds(lockedPayment, saga, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    if (decision.outcome === 'DEFINITIVELY_DECLINED') {
      await this.uow.transaction(async (client) => {
        const reason = decision.code ?? decision.declineReason ?? declineFallback;
        saga.markCompensating(reason);
        saga.transitionTo('AWAITING_RELEASE_REPLY');
        await this.commandDispatcher.dispatchReleaseFunds(payment, saga, reason, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    return false;
  }
}
