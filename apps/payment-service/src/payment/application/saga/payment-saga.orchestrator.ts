import { randomUUID } from 'node:crypto';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Submission } from '@ibanking/contracts/settlement';
import {
  type AccountClientPort,
  type LedgerClientPort,
  type ObligationGuardRepositoryPort,
  type PaymentOutboxPort,
  type PaymentRepositoryPort,
  type PaymentSagaRepositoryPort,
  type PaymentUnitOfWorkPort,
  type TransactionHandle,
  type UniversityClientPort,
} from '../ports/payment.ports';
import type { Payment, PaymentSaga, SagaStepName } from '../../domain';
import { CaptureResult, ReservationResult } from '@ibanking/contracts';
import { PaymentOutboxEventFactory } from '../events/payment-outbox-event.factory';
import { SagaCommandDispatcher } from './saga-command.dispatcher';

type SagaStepHandler = (saga: PaymentSaga) => Promise<boolean>;

export class PaymentSagaOrchestrator {
  private readonly logger = {
    debug: (msg: string) => console.debug(`[PaymentSagaOrchestrator] ${msg}`),
    log: (msg: string) => console.info(`[PaymentSagaOrchestrator] ${msg}`),
    warn: (msg: string) => console.warn(`[PaymentSagaOrchestrator] ${msg}`),
    error: (msg: string, stack?: string) =>
      console.error(`[PaymentSagaOrchestrator] ${msg}${stack ? `\n${stack}` : ''}`),
  };

  private readonly stepRegistry: ReadonlyMap<SagaStepName, SagaStepHandler>;

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    private readonly outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly accountClient: AccountClientPort,
    private readonly ledgerClient: LedgerClientPort,
    private readonly universityClient: UniversityClientPort,
    private readonly partnerBankId: string,
    private readonly tuitionWindowSeconds: number = 900,
    private readonly commandDispatcher?: SagaCommandDispatcher,
    private readonly maxAttempts: number = 20,
  ) {
    this.stepRegistry = new Map<SagaStepName, SagaStepHandler>([
      ['REVALIDATE', (saga) => this.stepRevalidate(saga)],
      [
        'AWAITING_RESERVE_REPLY',
        (saga) =>
          this.retryDispatchedCommand(saga, (p, s, tx) =>
            this.commandDispatcher!.dispatchReserveFunds(p, s, tx, this.tuitionWindowSeconds),
          ),
      ],
      ['DISPATCH_UNIVERSITY', (saga) => this.stepDispatchUniversity(saga)],
      ['AWAIT_UNIVERSITY', (saga) => this.stepAwaitUniversity(saga)],
      ['CAPTURE_ACCOUNT', (saga) => this.stepCaptureAccount(saga)],
      [
        'AWAITING_CAPTURE_REPLY',
        (saga) =>
          this.retryDispatchedCommand(saga, (p, s, tx) =>
            this.commandDispatcher!.dispatchCaptureFunds(p, s, tx),
          ),
      ],
      ['POST_LEDGER', (saga) => this.stepPostLedger(saga)],
      [
        'AWAITING_LEDGER_REPLY',
        (saga) =>
          this.retryDispatchedCommand(saga, (p, s, tx) =>
            this.commandDispatcher!.dispatchPostJournal(p, s, tx),
          ),
      ],
      ['FINALIZATION', (saga) => this.stepFinalization(saga)],
      ['COMPENSATE_RELEASE', (saga) => this.stepCompensateRelease(saga)],
      [
        'AWAITING_RELEASE_REPLY',
        (saga) =>
          this.retryDispatchedCommand(saga, (p, s, tx) =>
            this.commandDispatcher!.dispatchReleaseFunds(
              p,
              s,
              (s.payload.reason as string) ?? 'SETTLEMENT_REJECTED',
              tx,
            ),
          ),
      ],
    ]);
  }

  async executeStep(sagaId: string): Promise<boolean> {
    const saga = this.sagaRepository.tryClaimById
      ? await this.sagaRepository.tryClaimById(sagaId, randomUUID(), 30_000)
      : await this.sagaRepository.findById(sagaId);
    if (!saga || !saga.isRunnable()) {
      return false;
    }
    if (
      !this.sagaRepository.tryClaimById &&
      saga.leaseUntil &&
      saga.leaseUntil.getTime() > Date.now()
    ) {
      return false;
    }
    return this.executeStepWithSaga(saga);
  }

  async executeStepWithSaga(saga: PaymentSaga): Promise<boolean> {
    this.logger.debug(
      `Executing saga ${saga.id} step: ${saga.currentStep} (status: ${saga.status})`,
    );
    try {
      const stepHandler = this.stepRegistry.get(saga.currentStep);
      if (!stepHandler) {
        this.logger.warn(`Unknown saga step: ${saga.currentStep}`);
        return false;
      }
      return await stepHandler(saga);
    } catch (err) {
      this.logger.error(
        `Error executing saga ${saga.id} step ${saga.currentStep}: ${(err as Error).message}`,
        (err as Error).stack,
      );
      if (!(err as Error).message.includes('Stale worker') && saga.isRunnable()) {
        const expectedClaimToken = saga.heldClaimToken;
        await this.uow.transaction(async (client) => {
          const fresh = this.sagaRepository.findByIdForUpdate
            ? await this.sagaRepository.findByIdForUpdate(saga.id, client)
            : null;
          const target = fresh && fresh.claimToken === expectedClaimToken ? fresh : saga;
          if (!target.isRunnable()) return;
          if (target.attempts >= this.maxAttempts) {
            target.markStalled(`MAX_ATTEMPTS_EXCEEDED:${(err as Error).message.slice(0, 120)}`);
          } else {
            target.scheduleRetry(this.computeRetryDelayMs(2000, target.attempts));
          }
          await this.sagaRepository.update(target, client);
        });
      }
      return false;
    }
  }

  private computeRetryDelayMs(baseMs: number, attempts: number): number {
    const exp = Math.min(4, Math.max(0, attempts - 1));
    const raw = Math.min(15_000, baseMs * Math.pow(2, exp));
    const jitter = Math.floor(raw * 0.2 * (Math.random() * 2 - 1));
    return Math.max(500, raw + jitter);
  }

  private async releaseClaimLease(saga: PaymentSaga): Promise<void> {
    if (!saga.heldClaimToken) return;
    await this.uow
      .transaction(async (client) => {
        saga.releaseLease();
        await this.sagaRepository.update(saga, client);
      })
      .catch(() => undefined);
  }

  private async retryDispatchedCommand(
    saga: PaymentSaga,
    dispatchFn: (payment: Payment, saga: PaymentSaga, tx: TransactionHandle) => Promise<string>,
  ): Promise<boolean> {
    if (!this.commandDispatcher) return false;
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    await this.uow.transaction(async (client) => {
      await dispatchFn(payment, saga, client);
      await this.sagaRepository.update(saga, client);
    });
    return true;
  }

  private async failAndEmit(
    payment: Payment,
    saga: PaymentSaga,
    failureCode: string,
    releasedHold: boolean,
  ): Promise<void> {
    const now = new Date();
    await this.uow.transaction(async (client) => {
      if (releasedHold) {
        await this.obligationGuardRepository.release(payment.id, client);
      }
      payment.markFailed(failureCode, now);
      await this.paymentRepository.update(payment, client);
      saga.fail(failureCode, now);
      await this.sagaRepository.update(saga, client);
      await this.outbox.append(
        PaymentOutboxEventFactory.failed(payment, failureCode, releasedHold, now),
        client,
      );
    });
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
      await this.releaseClaimLease(saga);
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
      await this.failAndEmit(payment, saga, 'INVOICE_NOT_FOUND', false);
      return false;
    }

    const eligible = payment.revalidateTuition(obligationRes.obligation);
    if (eligible !== 'ELIGIBLE') {
      await this.failAndEmit(payment, saga, eligible, false);
      return false;
    }

    if (this.commandDispatcher) {
      const claimed = await this.uow.transaction(async (client) => {
        const ok = await this.obligationGuardRepository.claim(
          payment.obligationId,
          payment.id,
          client,
        );
        if (!ok) return false;
        saga.transitionTo('AWAITING_RESERVE_REPLY');
        await this.commandDispatcher!.dispatchReserveFunds(
          payment,
          saga,
          client,
          this.tuitionWindowSeconds,
        );
        await this.sagaRepository.update(saga, client);
        return true;
      });
      if (!claimed) {
        await this.failAndEmit(payment, saga, 'INVOICE_ALREADY_PAID', false);
        return false;
      }
      return true;
    }

    // Synchronous gRPC fallback mode (used in unit/fault-injection harnesses without Kafka)
    const claimed = await this.uow.transaction(async (client) => {
      return this.obligationGuardRepository.claim(payment.obligationId, payment.id, client);
    });

    if (!claimed) {
      await this.failAndEmit(payment, saga, 'INVOICE_ALREADY_PAID', false);
      return false;
    }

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
      // Keep obligation_guards row held while payment remains RUNNING/PROCESSING for retry!
      await this.uow.transaction(async (client) => {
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
      const reason = 'INSUFFICIENT_FUNDS';
      const now = new Date();
      await this.uow.transaction(async (client) => {
        await this.obligationGuardRepository.release(payment.id, client);
        payment.markFailed(reason, now);
        await this.paymentRepository.update(payment, client);
        saga.fail(reason, now);
        await this.sagaRepository.update(saga, client);
        await this.outbox.append(
          PaymentOutboxEventFactory.failed(payment, reason, false, now),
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
      await this.outbox.append(PaymentOutboxEventFactory.holdPlaced(payment, deadline), client);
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
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(payment.id, client)) ?? payment;
        if (lockedPayment.status === 'AWAITING_UNIVERSITY') {
          lockedPayment.confirmUniversity(submitOutcome);
          await this.paymentRepository.update(lockedPayment, client);
          await this.outbox.append(
            PaymentOutboxEventFactory.universityConfirmed(
              lockedPayment,
              submitOutcome.settlementId,
            ),
            client,
          );
        }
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
      if (payment.isAcceptWindowExpired()) {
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
        const lockedPayment =
          (await this.paymentRepository.findByIdForUpdate(payment.id, client)) ?? payment;
        if (lockedPayment.status === 'AWAITING_UNIVERSITY') {
          lockedPayment.confirmUniversity(inquiry);
          await this.paymentRepository.update(lockedPayment, client);
          await this.outbox.append(
            PaymentOutboxEventFactory.universityConfirmed(lockedPayment, inquiry.settlementId),
            client,
          );
        }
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
      if (saga.activeCommandId) {
        return this.retryDispatchedCommand(saga, (p, s, tx) =>
          this.commandDispatcher!.dispatchCaptureFunds(p, s, tx),
        );
      }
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
      if (saga.activeCommandId) {
        return this.retryDispatchedCommand(saga, (p, s, tx) =>
          this.commandDispatcher!.dispatchPostJournal(p, s, tx),
        );
      }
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
    const now = new Date();
    await this.uow.transaction(async (client) => {
      const payment = await this.paymentRepository.findByIdForUpdate(saga.id, client);
      if (!payment) return;

      payment.markSucceeded(saga.payload, now);
      await this.paymentRepository.update(payment, client);
      // Keep obligation_guards row permanently on SUCCEEDED (INV-002).
      saga.complete(now);
      await this.sagaRepository.update(saga, client);

      const journalId =
        (saga.payload.ledger as { journal_id?: string; journalId?: string })?.journal_id ||
        (saga.payload.ledger as { journal_id?: string; journalId?: string })?.journalId ||
        (saga.payload.journalId as string) ||
        payment.id;

      await this.outbox.append(PaymentOutboxEventFactory.captured(payment, journalId, now), client);
      await this.outbox.append(PaymentOutboxEventFactory.receiptRequested(payment, now), client);
    });

    return true;
  }

  private async stepCompensateRelease(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.paymentRepository.findById(saga.id);
    if (!payment) return false;

    const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';

    if (this.commandDispatcher) {
      if (saga.activeCommandId) {
        return this.retryDispatchedCommand(saga, (p, s, tx) =>
          this.commandDispatcher!.dispatchReleaseFunds(p, s, reason, tx),
        );
      }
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

    await this.failAndEmit(payment, saga, reason, true);
    return true;
  }
}
