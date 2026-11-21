import { Inject, Injectable, Logger } from '@nestjs/common';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  ACCOUNT_CLIENT_PORT,
  LEDGER_CLIENT_PORT,
  OBLIGATION_GUARD_REPOSITORY_PORT,
  PAYMENT_OUTBOX_PORT,
  PAYMENT_REPOSITORY_PORT,
  PAYMENT_SAGA_REPOSITORY_PORT,
  PAYMENT_UNIT_OF_WORK_PORT,
  UNIVERSITY_CLIENT_PORT,
  type AccountClientPort,
  type LedgerClientPort,
  type ObligationGuardRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type UniversityClientPort,
} from '../ports/payment.ports';
import type { PaymentSaga } from '../../domain';
import {
  CaptureResult,
  formatUtcMicrosecondIso,
  KAFKA_TOPICS,
  ReservationResult,
} from '@ibanking/contracts';
import { SagaCommandDispatcher } from './saga-command.dispatcher';

@Injectable()
export class PaymentSagaOrchestrator {
  private readonly logger = new Logger(PaymentSagaOrchestrator.name);

  constructor(
    @Inject(PAYMENT_REPOSITORY_PORT)
    private readonly paymentRepository: PaymentRepositoryPort,
    @Inject(OBLIGATION_GUARD_REPOSITORY_PORT)
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    @Inject(PAYMENT_SAGA_REPOSITORY_PORT)
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    @Inject(PAYMENT_OUTBOX_PORT)
    private readonly outbox: PaymentOutboxPort,
    @Inject(PAYMENT_UNIT_OF_WORK_PORT)
    private readonly uow: PaymentUnitOfWorkPort,
    @Inject(ACCOUNT_CLIENT_PORT)
    private readonly accountClient: AccountClientPort,
    @Inject(LEDGER_CLIENT_PORT)
    private readonly ledgerClient: LedgerClientPort,
    @Inject(UNIVERSITY_CLIENT_PORT)
    private readonly universityClient: UniversityClientPort,
    private readonly partnerBankId: string,
    private readonly tuitionWindowSeconds: number = 900,
    private readonly commandDispatcher?: SagaCommandDispatcher,
  ) {}

  async executeStep(sagaId: string): Promise<boolean> {
    const saga = await this.sagaRepository.findById(sagaId);
    if (!saga || (saga.status !== 'RUNNING' && saga.status !== 'COMPENSATING')) {
      return false;
    }
    if (saga.leaseUntil && saga.leaseUntil.getTime() > Date.now()) {
      return false;
    }
    return this.executeStepWithSaga(saga);
  }

  async executeStepWithSaga(saga: PaymentSaga): Promise<boolean> {
    this.logger.debug(
      `Executing saga ${saga.id} step: ${saga.currentStep} (status: ${saga.status})`,
    );
    try {
      switch (saga.currentStep) {
        case 'REVALIDATE':
          return await this.stepRevalidate(saga);
        case 'AWAITING_RESERVE_REPLY':
          return await this.stepRetryReserve(saga);
        case 'DISPATCH_UNIVERSITY':
          return await this.stepDispatchUniversity(saga);
        case 'AWAIT_UNIVERSITY':
          return await this.stepAwaitUniversity(saga);
        case 'CAPTURE_ACCOUNT':
          return await this.stepCaptureAccount(saga);
        case 'AWAITING_CAPTURE_REPLY':
          return await this.stepRetryCapture(saga);
        case 'POST_LEDGER':
          return await this.stepPostLedger(saga);
        case 'AWAITING_LEDGER_REPLY':
          return await this.stepRetryPostLedger(saga);
        case 'FINALIZATION':
          return await this.stepFinalization(saga);
        case 'COMPENSATE_RELEASE':
          return await this.stepCompensateRelease(saga);
        case 'AWAITING_RELEASE_REPLY':
          return await this.stepRetryRelease(saga);
        default:
          this.logger.warn(`Unknown saga step: ${saga.currentStep}`);
          return false;
      }
    } catch (err) {
      this.logger.error(
        `Error executing saga ${saga.id} step ${saga.currentStep}: ${(err as Error).message}`,
        (err as Error).stack,
      );
      if (!(err as Error).message.includes('Stale worker')) {
        await this.uow.transaction(async (client) => {
          saga.scheduleRetry(3000);
          await this.sagaRepository.update(saga, client);
        });
      }
      return false;
    }
  }

  private async stepRetryReserve(saga: PaymentSaga): Promise<boolean> {
    if (!this.commandDispatcher) return false;
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    await this.uow.transaction(async (client) => {
      await this.commandDispatcher!.dispatchReserveFunds(
        payment,
        saga,
        client,
        this.tuitionWindowSeconds,
      );
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepRetryCapture(saga: PaymentSaga): Promise<boolean> {
    if (!this.commandDispatcher) return false;
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    await this.uow.transaction(async (client) => {
      await this.commandDispatcher!.dispatchCaptureFunds(payment, saga, client);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepRetryPostLedger(saga: PaymentSaga): Promise<boolean> {
    if (!this.commandDispatcher) return false;
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    await this.uow.transaction(async (client) => {
      await this.commandDispatcher!.dispatchPostJournal(payment, saga, client);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepRetryRelease(saga: PaymentSaga): Promise<boolean> {
    if (!this.commandDispatcher) return false;
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';
    await this.uow.transaction(async (client) => {
      await this.commandDispatcher!.dispatchReleaseFunds(payment, saga, reason, client);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepRevalidate(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) {
      await this.uow.transaction(async (client) => {
        saga.fail('PAYMENT_NOT_FOUND');
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (payment.status !== 'PROCESSING') {
      return false;
    }

    const obligationRes = await this.universityClient.lookupObligation(payment.obligationId);
    if (obligationRes.kind === 'unavailable') {
      this.logger.warn(
        `University lookup unavailable during REVALIDATE for payment ${payment.id}; scheduling retry`,
      );
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (obligationRes.kind === 'missing') {
      const reason = 'INVOICE_NOT_FOUND';
      await this.uow.transaction(async (client) => {
        payment.markFailed(reason);
        await this.paymentRepository.update(payment, client);
        saga.fail(reason);
        await this.sagaRepository.update(saga, client);
        await this.outbox.append(
          {
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: payment.version,
            payerId: payment.payerId,
            eventType: 'banking.payment.failed.v1',
            topic: KAFKA_TOPICS.PAYMENT_EVENTS,
            partitionKey: payment.payerId,
            payload: {
              paymentId: payment.id,
              payerId: payment.payerId,
              obligationId: payment.obligationId,
              amountVnd: payment.amountVnd.toString(),
              status: 'FAILED',
              failureCode: reason,
              releasedHold: false,
              completedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          client,
        );
      });
      return false;
    }

    const eligible = payment.revalidateTuition(obligationRes.obligation);
    if (eligible !== 'ELIGIBLE') {
      await this.uow.transaction(async (client) => {
        payment.markFailed(eligible);
        await this.paymentRepository.update(payment, client);
        saga.fail(eligible);
        await this.sagaRepository.update(saga, client);
        await this.outbox.append(
          {
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: payment.version,
            payerId: payment.payerId,
            eventType: 'banking.payment.failed.v1',
            topic: KAFKA_TOPICS.PAYMENT_EVENTS,
            partitionKey: payment.payerId,
            payload: {
              paymentId: payment.id,
              payerId: payment.payerId,
              obligationId: payment.obligationId,
              amountVnd: payment.amountVnd.toString(),
              status: 'FAILED',
              failureCode: eligible,
              releasedHold: false,
              completedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          client,
        );
      });
      return false;
    }

    // Claim local obligation guard before calling Account reservation
    const claimed = await this.uow.transaction(async (client) => {
      return this.obligationGuardRepository.claim(payment.obligationId, payment.id, client);
    });

    if (!claimed) {
      await this.uow.transaction(async (client) => {
        payment.markFailed('INVOICE_ALREADY_PAID');
        await this.paymentRepository.update(payment, client);
        saga.fail('INVOICE_ALREADY_PAID');
        await this.sagaRepository.update(saga, client);
        await this.outbox.append(
          {
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: payment.version,
            payerId: payment.payerId,
            eventType: 'banking.payment.failed.v1',
            topic: KAFKA_TOPICS.PAYMENT_EVENTS,
            partitionKey: payment.payerId,
            payload: {
              paymentId: payment.id,
              payerId: payment.payerId,
              obligationId: payment.obligationId,
              amountVnd: payment.amountVnd.toString(),
              status: 'FAILED',
              failureCode: 'INVOICE_ALREADY_PAID',
              releasedHold: false,
              completedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          client,
        );
      });
      return false;
    }

    if (this.commandDispatcher) {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAITING_RESERVE_REPLY');
        await this.commandDispatcher!.dispatchReserveFunds(
          payment,
          saga,
          client,
          this.tuitionWindowSeconds,
        );
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    // Call Account Service gRPC to reserve funds
    let reservationRes;
    try {
      reservationRes = await this.accountClient.reserveFunds({
        account_id: payment.accountId,
        payment_id: payment.id,
        amount_vnd: payment.amountVnd.toString(),
        ttl_seconds: this.tuitionWindowSeconds,
      });
    } catch (err) {
      this.logger.error(`Account reserveFunds RPC failed: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        await this.obligationGuardRepository.release(payment.id, client);
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    const reservationOk =
      reservationRes.result === ReservationResult.SUCCESS ||
      reservationRes.result === ReservationResult.ALREADY_RESERVED ||
      (reservationRes.result as unknown) === 'RESERVATION_RESULT_SUCCESS' ||
      (reservationRes.result as unknown) === 'RESERVATION_RESULT_ALREADY_RESERVED';

    if (!reservationOk) {
      await this.uow.transaction(async (client) => {
        await this.obligationGuardRepository.release(payment.id, client);
        const reason = 'INSUFFICIENT_FUNDS';
        payment.markFailed(reason);
        await this.paymentRepository.update(payment, client);
        saga.fail(reason);
        await this.sagaRepository.update(saga, client);
        await this.outbox.append(
          {
            aggregateType: 'Payment',
            aggregateId: payment.id,
            aggregateVersion: payment.version,
            payerId: payment.payerId,
            eventType: 'banking.payment.failed.v1',
            topic: KAFKA_TOPICS.PAYMENT_EVENTS,
            partitionKey: payment.payerId,
            payload: {
              paymentId: payment.id,
              payerId: payment.payerId,
              obligationId: payment.obligationId,
              amountVnd: payment.amountVnd.toString(),
              status: 'FAILED',
              failureCode: reason,
              releasedHold: false,
              completedAt: formatUtcMicrosecondIso(new Date()),
            },
          },
          client,
        );
      });
      return false;
    }

    const deadline = new Date(Date.now() + this.tuitionWindowSeconds * 1000);
    const envelopeBody: Submission = {
      obligationId: payment.obligationId,
      expectedVersion: payment.obligationVersion,
      amountVnd: payment.amountVnd.toString(),
      currency: 'VND',
      acceptUntil: deadline.toISOString(),
    };
    const fingerprint = submissionFingerprint(this.partnerBankId, payment.id, envelopeBody);

    await this.uow.transaction(async (client) => {
      payment.placeHold(deadline, envelopeBody, fingerprint);
      await this.paymentRepository.update(payment, client);
      saga.transitionTo('DISPATCH_UNIVERSITY', { envelope: envelopeBody, fingerprint });
      await this.sagaRepository.update(saga, client);
      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.payment.hold-placed.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payment.payerId,
          payload: {
            paymentId: payment.id,
            payerId: payment.payerId,
            obligationId: payment.obligationId,
            amountVnd: payment.amountVnd.toString(),
            status: 'AWAITING_UNIVERSITY',
            acceptUntil: formatUtcMicrosecondIso(deadline),
          },
        },
        client,
      );
    });

    return true;
  }

  private async stepDispatchUniversity(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    const payload = payment.requestEnvelope as Submission;
    let submitOutcome;
    try {
      submitOutcome = await this.universityClient.submitPayment({
        paymentId: payment.id,
        body: payload,
      });
    } catch (err) {
      this.logger.warn(`University submitPayment timed out or failed: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAIT_UNIVERSITY', { error: (err as Error).message });
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (submitOutcome.outcome === 'ACCEPTED') {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('CAPTURE_ACCOUNT', { outcome: submitOutcome });
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    if (submitOutcome.outcome === 'REJECTED' || submitOutcome.outcome === 'CLOSED') {
      await this.uow.transaction(async (client) => {
        saga.markCompensating(submitOutcome.code ?? submitOutcome.outcome);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    // Status is QUEUED
    await this.uow.transaction(async (client) => {
      saga.transitionTo('AWAIT_UNIVERSITY', { outcome: submitOutcome });
      saga.scheduleRetry(2000);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepAwaitUniversity(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    let inquiry;
    try {
      inquiry = await this.universityClient.inquirePayment(payment.id);
    } catch (err) {
      this.logger.warn(`University inquirePayment error: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (!inquiry || inquiry.outcome === 'QUEUED') {
      const isDue = payment.acceptUntil && Date.now() >= payment.acceptUntil.getTime();
      if (isDue) {
        try {
          const closureRes = await this.universityClient.closePayment({
            paymentId: payment.id,
            body: payment.requestEnvelope,
          });
          if (closureRes.outcome === 'CLOSED' || closureRes.outcome === 'REJECTED') {
            await this.uow.transaction(async (client) => {
              saga.markCompensating(closureRes.code ?? closureRes.outcome);
              await this.sagaRepository.update(saga, client);
            });
            return true;
          }
        } catch (err) {
          this.logger.warn(
            `University closure failed or window still open: ${(err as Error).message}`,
          );
        }
      }

      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(2000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    if (inquiry.outcome === 'ACCEPTED') {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('CAPTURE_ACCOUNT', { outcome: inquiry });
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    if (inquiry.outcome === 'REJECTED' || inquiry.outcome === 'CLOSED') {
      await this.uow.transaction(async (client) => {
        saga.markCompensating(inquiry.code ?? inquiry.outcome);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    return false;
  }

  private async stepCaptureAccount(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    if (this.commandDispatcher) {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAITING_CAPTURE_REPLY');
        await this.commandDispatcher!.dispatchCaptureFunds(payment, saga, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    let captureRes;
    try {
      captureRes = await this.accountClient.captureReservation({
        payment_id: payment.id,
        amount_vnd: payment.amountVnd.toString(),
        operation_reference: 'SAGA_CAPTURE',
      });
    } catch (err) {
      this.logger.error(`Account captureReservation RPC failed: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    const captureOk =
      captureRes.result === CaptureResult.SUCCESS ||
      captureRes.result === CaptureResult.ALREADY_CAPTURED ||
      (captureRes.result as unknown) === 'CAPTURE_RESULT_SUCCESS' ||
      (captureRes.result as unknown) === 'CAPTURE_RESULT_ALREADY_CAPTURED';

    if (captureOk) {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('POST_LEDGER', { capture: captureRes });
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    this.logger.error(`Unexpected captureReservation result: ${captureRes.result}`);
    await this.uow.transaction(async (client) => {
      saga.scheduleRetry(5000);
      await this.sagaRepository.update(saga, client);
    });
    return false;
  }

  private async stepPostLedger(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    if (this.commandDispatcher) {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAITING_LEDGER_REPLY');
        await this.commandDispatcher!.dispatchPostJournal(payment, saga, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    let ledgerRes;
    try {
      ledgerRes = await this.ledgerClient.postCaptureJournal({
        payment_id: payment.id,
        payer_account_id: payment.accountId,
        amount_vnd: payment.amountVnd.toString(),
      });
    } catch (err) {
      this.logger.error(`Ledger postCaptureJournal RPC failed: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    await this.uow.transaction(async (client) => {
      saga.transitionTo('FINALIZATION', { ledger: ledgerRes });
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async stepFinalization(saga: PaymentSaga): Promise<boolean> {
    await this.uow.transaction(async (client) => {
      const payment = await this.paymentRepository.findByIdForUpdate(saga.id, client);
      if (!payment) return;

      payment.markSucceeded(saga.payload);
      await this.paymentRepository.update(payment, client);
      await this.obligationGuardRepository.release(payment.id, client);
      saga.complete();
      await this.sagaRepository.update(saga, client);

      const journalId =
        (saga.payload.ledger as { journal_id?: string; journalId?: string })?.journal_id ||
        (saga.payload.ledger as { journal_id?: string; journalId?: string })?.journalId ||
        (saga.payload.journalId as string) ||
        payment.id;

      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.payment.captured.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payment.payerId,
          payload: {
            paymentId: payment.id,
            payerId: payment.payerId,
            accountId: payment.accountId,
            obligationId: payment.obligationId,
            ...(payment.studentId ? { mssv: payment.studentId } : {}),
            amountVnd: payment.amountVnd.toString(),
            recipientEmail: payment.recipientEmail,
            journalId,
            completedAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );

      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.email.receipt-requested.v1',
          topic: KAFKA_TOPICS.EMAIL_REQUESTS,
          partitionKey: payment.payerId,
          payload: {
            kind: 'RECEIPT_EMAIL',
            paymentId: payment.id,
            payerId: payment.payerId,
            recipientEmail: payment.recipientEmail,
            amountVnd: payment.amountVnd.toString(),
            completedAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );
    });

    return true;
  }

  private async stepCompensateRelease(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';

    if (this.commandDispatcher) {
      await this.uow.transaction(async (client) => {
        saga.transitionTo('AWAITING_RELEASE_REPLY');
        await this.commandDispatcher!.dispatchReleaseFunds(payment, saga, reason, client);
        await this.sagaRepository.update(saga, client);
      });
      return true;
    }

    try {
      await this.accountClient.releaseReservation({
        payment_id: payment.id,
        reason: 'UNIVERSITY_DECLINED',
      });
    } catch (err) {
      this.logger.error(`Account releaseReservation RPC failed: ${(err as Error).message}`);
      await this.uow.transaction(async (client) => {
        saga.scheduleRetry(3000);
        await this.sagaRepository.update(saga, client);
      });
      return false;
    }

    await this.uow.transaction(async (client) => {
      const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';
      payment.markFailed(reason);
      await this.paymentRepository.update(payment, client);
      await this.obligationGuardRepository.release(payment.id, client);
      saga.fail(reason);
      await this.sagaRepository.update(saga, client);

      await this.outbox.append(
        {
          aggregateType: 'Payment',
          aggregateId: payment.id,
          aggregateVersion: payment.version,
          payerId: payment.payerId,
          eventType: 'banking.payment.failed.v1',
          topic: KAFKA_TOPICS.PAYMENT_EVENTS,
          partitionKey: payment.payerId,
          payload: {
            paymentId: payment.id,
            payerId: payment.payerId,
            obligationId: payment.obligationId,
            amountVnd: payment.amountVnd.toString(),
            status: 'FAILED',
            failureCode: reason,
            releasedHold: true,
            completedAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );
    });

    return true;
  }
}
