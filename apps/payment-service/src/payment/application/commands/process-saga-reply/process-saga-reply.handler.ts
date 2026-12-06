import type { SagaReplyEnvelope } from '@ibanking/contracts';
import type { Submission } from '@ibanking/contracts/settlement';
import { submissionFingerprint } from '@ibanking/runtime/partner-identity';
import type { Payment, PaymentSaga } from '../../../domain';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import type {
  ConsumerInboxPort,
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  SagaLane,
  SagaWakeUpPort,
  TransactionHandle,
} from '../../ports/payment.ports';
import type { SagaCommandDispatcher } from '../../saga/saga-command.dispatcher';

interface ReplyContext {
  reply: SagaReplyEnvelope;
  payment: Payment;
  saga: PaymentSaga;
  tx: TransactionHandle;
  requestWake: (lane: SagaLane) => void;
}

type SagaReplyProcessor = (ctx: ReplyContext) => Promise<boolean>;

/**
 * Application handler for incoming Saga command replies from Account & Ledger services.
 * Coordinates UoW locking, consumer inbox deduplication, command-ID fencing,
 * strategy-based reply routing, and atomic outbox emission.
 */
export class ProcessSagaReplyHandler {
  private readonly logger = {
    debug: (msg: string) => console.debug(`[ProcessSagaReplyHandler] ${msg}`),
    log: (msg: string) => console.info(`[ProcessSagaReplyHandler] ${msg}`),
    warn: (msg: string) => console.warn(`[ProcessSagaReplyHandler] ${msg}`),
    error: (msg: string) => console.error(`[ProcessSagaReplyHandler] ${msg}`),
  };
  private readonly replyRegistry: ReadonlyMap<string, SagaReplyProcessor>;

  constructor(
    private readonly paymentRepository: PaymentRepositoryPort,
    private readonly sagaRepository: PaymentSagaRepositoryPort,
    private readonly obligationGuardRepository: ObligationGuardRepositoryPort,
    private readonly outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly inbox: ConsumerInboxPort,
    private readonly commandDispatcher: SagaCommandDispatcher,
    private readonly partnerBankId: string = 'test-bank',
    private readonly tuitionWindowSeconds: number = 900,
    private readonly sagaWakeUp?: SagaWakeUpPort,
  ) {
    this.replyRegistry = new Map<string, SagaReplyProcessor>([
      ['account.reply.reserve-funds.v1', (ctx) => this.handleReserveReply(ctx)],
      ['account.reply.capture-funds.v1', (ctx) => this.handleCaptureReply(ctx)],
      ['ledger.reply.post-journal.v1', (ctx) => this.handleLedgerReply(ctx)],
      ['account.reply.release-funds.v1', (ctx) => this.handleReleaseReply(ctx)],
    ]);
  }

  async execute(reply: SagaReplyEnvelope): Promise<boolean> {
    this.logger.debug(
      `Handling saga reply ${reply.replyId} (${reply.replyType}) for payment ${reply.correlationId} status ${reply.status}`,
    );

    let wakeLane: SagaLane | null = null;
    const handled = await this.uow.transaction(async (tx: TransactionHandle) => {
      const isNew = await this.inbox.recordIfNew(
        'payment-saga-reply-consumer',
        reply.replyId,
        reply.replyType,
        tx,
      );
      if (!isNew) {
        this.logger.log(`Reply ${reply.replyId} already processed in consumer_inbox`);
        return true;
      }

      const payment = await this.paymentRepository.findByIdForUpdate(reply.correlationId, tx);
      if (!payment) {
        this.logger.warn(`Payment ${reply.correlationId} not found for reply ${reply.replyId}`);
        return false;
      }

      const saga = this.sagaRepository.findByIdForUpdate
        ? await this.sagaRepository.findByIdForUpdate(reply.correlationId, tx)
        : await this.sagaRepository.findById(reply.correlationId, tx);
      if (!saga) {
        this.logger.warn(
          `Saga ${reply.correlationId} not in runnable state for reply ${reply.replyId}`,
        );
        return true;
      }

      const acceptance = saga.canAcceptReply(reply.replyType, reply.commandId);
      if (acceptance === 'TERMINAL') {
        this.logger.warn(
          `Saga ${reply.correlationId} not in runnable state for reply ${reply.replyId}`,
        );
        return true;
      }
      if (acceptance === 'COMPENSATING_DROP') {
        this.logger.warn(
          `Dropping late reply ${reply.replyId} (${reply.replyType}) as saga is already COMPENSATING`,
        );
        return true;
      }
      if (acceptance === 'STALE_COMMAND') {
        this.logger.warn(
          `Dropping stale reply ${reply.replyId} for saga ${payment.id}: commandId mismatch (expected ${saga.lastCommandId}, received ${reply.commandId})`,
        );
        return true;
      }

      const handler = this.replyRegistry.get(reply.replyType);
      if (!handler) {
        this.logger.warn(`Unknown reply type: ${reply.replyType}`);
        return false;
      }

      return handler({
        reply,
        payment,
        saga,
        tx,
        requestWake: (lane) => {
          wakeLane = lane;
        },
      });
    });

    if (handled && wakeLane) {
      this.sagaWakeUp?.notifyRunnable(wakeLane, reply.correlationId);
    }

    return handled;
  }

  private async handleReserveReply({
    reply,
    payment,
    saga,
    tx,
    requestWake,
  }: ReplyContext): Promise<boolean> {
    if (saga.currentStep !== 'REVALIDATE' && saga.currentStep !== 'AWAITING_RESERVE_REPLY') {
      this.logger.warn(
        `Dropping reserve reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
      );
      return true;
    }

    if (reply.status === 'SUCCESS') {
      saga.transitionTo('DISPATCH_UNIVERSITY', { reservation: reply.payload });

      const acceptUntil = new Date(Date.now() + this.tuitionWindowSeconds * 1000);
      const submissionPayload: Submission = {
        obligationId: payment.obligationId,
        expectedVersion: payment.obligationVersion,
        amountVnd: payment.amountVnd.toString(),
        currency: 'VND',
        acceptUntil: acceptUntil.toISOString(),
      };
      const fingerprint = submissionFingerprint(this.partnerBankId, payment.id, submissionPayload);

      payment.placeHold(acceptUntil, submissionPayload, fingerprint);
      await this.paymentRepository.update(payment, tx);
      await this.sagaRepository.update(saga, tx);
      await this.outbox.append(PaymentOutboxEventFactory.holdPlaced(payment, acceptUntil), tx);
      requestWake('university');
      return true;
    }

    this.logger.warn(`Reserve funds rejected for payment ${payment.id}: ${reply.code}`);
    const failureCode = `RESERVE_FAILED_${reply.code}`;
    await this.failPaymentAndSaga(payment, saga, failureCode, false, tx);
    return true;
  }

  private async handleCaptureReply({ reply, payment, saga, tx }: ReplyContext): Promise<boolean> {
    if (saga.currentStep !== 'CAPTURE_ACCOUNT' && saga.currentStep !== 'AWAITING_CAPTURE_REPLY') {
      this.logger.warn(
        `Dropping capture reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
      );
      return true;
    }

    if (reply.status === 'SUCCESS') {
      if (payment.status === 'AWAITING_UNIVERSITY') {
        this.logger.error(
          'Ignoring capture reply received before bound University acceptance for ' + payment.id,
        );
        return false;
      }
      saga.transitionTo('AWAITING_LEDGER_REPLY', { capture: reply.payload });
      await this.commandDispatcher.dispatchPostJournal(payment, saga, tx);
      await this.sagaRepository.update(saga, tx);
      return true;
    }

    this.logger.error(
      `Capture reply returned non-success for payment ${payment.id}: ${reply.code}`,
    );
    // Clear activeCommandId so the next retry dispatches a fresh commandId instead of re-hitting
    // Account's cached non-success consumer_inbox reply forever.
    saga.scheduleRetry(3000, new Date(), { clearActiveCommand: true });
    await this.sagaRepository.update(saga, tx);
    return true;
  }

  private async handleLedgerReply({ reply, payment, saga, tx }: ReplyContext): Promise<boolean> {
    if (saga.currentStep !== 'POST_LEDGER' && saga.currentStep !== 'AWAITING_LEDGER_REPLY') {
      this.logger.warn(
        `Dropping ledger reply ${reply.replyId} because saga ${payment.id} is in step ${saga.currentStep}`,
      );
      return true;
    }

    if (reply.status === 'SUCCESS') {
      const now = new Date();
      payment.markSucceeded(saga.payload, now);
      await this.paymentRepository.update(payment, tx);
      // Keep obligation_guards row permanently on SUCCEEDED so READ COMMITTED claim()
      // cannot slip through concurrently with guard deletion (INV-002).

      saga.complete(now);
      await this.sagaRepository.update(saga, tx);

      const journalId =
        typeof reply.payload === 'object' && reply.payload !== null && 'journalId' in reply.payload
          ? String((reply.payload as { journalId?: string }).journalId)
          : payment.id;

      await this.outbox.append(PaymentOutboxEventFactory.captured(payment, journalId, now), tx);
      await this.outbox.append(PaymentOutboxEventFactory.receiptRequested(payment, now), tx);
      return true;
    }

    this.logger.error(`Ledger reply returned non-success for payment ${payment.id}`);
    saga.scheduleRetry(3000, new Date(), { clearActiveCommand: true });
    await this.sagaRepository.update(saga, tx);
    return true;
  }

  private async handleReleaseReply({ reply, payment, saga, tx }: ReplyContext): Promise<boolean> {
    if (
      saga.status !== 'COMPENSATING' ||
      (saga.currentStep !== 'COMPENSATE_RELEASE' && saga.currentStep !== 'AWAITING_RELEASE_REPLY')
    ) {
      this.logger.warn(
        `Dropping release reply ${reply.replyId} because saga ${payment.id} is in status ${saga.status}, step ${saga.currentStep}`,
      );
      return true;
    }

    if (reply.status !== 'SUCCESS') {
      this.logger.error(
        `Release funds reply failed for payment ${payment.id}: ${reply.code}. Retrying release; hold remains unreleased.`,
      );
      saga.scheduleRetry(3000, new Date(), { clearActiveCommand: true });
      await this.sagaRepository.update(saga, tx);
      return true;
    }

    const reason = (saga.payload.reason as string) ?? 'SETTLEMENT_REJECTED';
    await this.failPaymentAndSaga(payment, saga, reason, true, tx);
    return true;
  }

  private async failPaymentAndSaga(
    payment: Payment,
    saga: PaymentSaga,
    failureCode: string,
    releasedHold: boolean,
    tx: TransactionHandle,
  ): Promise<void> {
    const now = new Date();
    payment.markFailed(failureCode, now);
    await this.paymentRepository.update(payment, tx);
    await this.obligationGuardRepository.release(payment.id, tx);

    saga.fail(failureCode, now);
    await this.sagaRepository.update(saga, tx);
    await this.outbox.append(
      PaymentOutboxEventFactory.failed(payment, failureCode, releasedHold, now),
      tx,
    );
  }
}
