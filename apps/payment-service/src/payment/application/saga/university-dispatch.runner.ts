import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
} from '../ports/payment.ports';
import {
  UNIVERSITY_GATEWAY_PORT,
  type UniversityGatewayPort,
} from '../ports/university-gateway.port';
import { SagaCommandDispatcher } from './saga-command.dispatcher';
import { StaleWorkerError, type PaymentSaga } from '../../domain';

@Injectable()
export class UniversityDispatchRunner {
  private readonly logger = new Logger(UniversityDispatchRunner.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    @Inject(UNIVERSITY_GATEWAY_PORT)
    private readonly universityGateway: UniversityGatewayPort,
    private readonly commandDispatcher: SagaCommandDispatcher,
    private readonly tuitionWindowSeconds: number = 900,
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
    if (!payment) return false;

    const acceptUntil =
      payment.acceptUntil ?? new Date(Date.now() + this.tuitionWindowSeconds * 1000);
    const persistedEnvelope = payment.requestEnvelope as Submission | null;

    let decision;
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

    if (decision.outcome === 'CONFIRMED') {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('CAPTURE_ACCOUNT', { decision });
        await this.commandDispatcher.dispatchCaptureFunds(payment, saga, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    if (decision.outcome === 'DEFINITIVELY_DECLINED') {
      await this.uow.transaction(async (client) => {
        const reason = decision.code ?? decision.declineReason ?? 'UNIVERSITY_DECLINED';
        saga.markCompensating(reason);
        await this.commandDispatcher.dispatchReleaseFunds(payment, saga, reason, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    // PENDING_ASYNC (QUEUED)
    await this.uow.transaction(async (client) => {
      saga.transitionTo('AWAIT_UNIVERSITY', { decision });
      saga.scheduleRetry(2000);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async executeAwait(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    const persistedEnvelope = payment.requestEnvelope as Submission | null;

    let decision;
    try {
      decision = await this.universityGateway.inquireTuitionSettlement(payment.id);
    } catch (err) {
      this.logger.warn(
        `University inquiry error for payment ${payment.id}: ${(err as Error).message}`,
      );
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    const isDue = Boolean(payment.acceptUntil && Date.now() >= payment.acceptUntil.getTime());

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

          if (closureDecision.outcome === 'CONFIRMED') {
            await this.uow.transaction(async (client) => {
              saga.transitionTo('CAPTURE_ACCOUNT', { decision: closureDecision });
              await this.commandDispatcher.dispatchCaptureFunds(payment, saga, client);
              await this.sagaRepository.update(saga, client);
            });
            return true;
          }

          if (closureDecision.outcome === 'DEFINITIVELY_DECLINED') {
            await this.uow.transaction(async (client) => {
              const reason =
                closureDecision.code ?? closureDecision.declineReason ?? 'SETTLEMENT_CLOSED';
              saga.markCompensating(reason);
              await this.commandDispatcher.dispatchReleaseFunds(payment, saga, reason, client);
              await this.sagaRepository.update(saga, client);
            });
            return true;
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

    if (decision.outcome === 'CONFIRMED') {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('CAPTURE_ACCOUNT', { decision });
        await this.commandDispatcher.dispatchCaptureFunds(payment, saga, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    if (decision.outcome === 'DEFINITIVELY_DECLINED') {
      await this.uow.transaction(async (client) => {
        const reason = decision.code ?? decision.declineReason ?? 'UNIVERSITY_DECLINED';
        saga.markCompensating(reason);
        await this.commandDispatcher.dispatchReleaseFunds(payment, saga, reason, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    return false;
  }
}
