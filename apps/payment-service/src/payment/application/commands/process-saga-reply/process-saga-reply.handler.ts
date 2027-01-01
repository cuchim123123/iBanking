import type { SagaCommandEncoder } from '../../ports/saga-command.port';
import { prepareSagaCommand } from '../../saga/saga-command.dispatcher';
import { recordPostedPayment } from '../../saga/record-posted-payment';
import type { Payment, PaymentSaga } from '../../../domain';
import {
  confirmsParticipantEffect,
  confirmsReservationState,
  type ParticipantReply,
} from '../../../domain/participant-evidence';
import type { UniversitySubmission } from '../../../domain/university-evidence';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import type { SagaWakeUpPort } from '../../ports/payment.ports';
import type { ParticipantEvidencePort } from '../../ports/participant-evidence.port';
import type {
  SagaReplyTransaction,
  SagaReplyUnitOfWork,
} from '../../ports/saga-reply.unit-of-work.port';
import type { ProcessSagaReplyCommand } from './process-saga-reply.command';

export class ProcessSagaReplyHandler {
  constructor(
    private readonly uow: SagaReplyUnitOfWork,
    private readonly owners: ParticipantEvidencePort,
    private readonly bankId: string,
    private readonly universityWindowSeconds: number,
    private readonly fingerprint: (paymentId: string, submission: UniversitySubmission) => string,
    private readonly encode: SagaCommandEncoder,
    private readonly wake?: SagaWakeUpPort,
  ) {}

  async execute({ reply, digest }: ProcessSagaReplyCommand): Promise<boolean> {
    // Confirm legacy evidence at its owner outside all Payment locks. Transport errors
    // propagate and leave the Kafka offset uncommitted. Recheck correlation under lock.
    const [evidence, accountCapture] = await Promise.all([
      reply.outcome === 'SUCCESS' || reply.step === 'RESERVE'
        ? this.owners.inquire(reply.paymentId, reply.step)
        : null,
      reply.outcome === 'SUCCESS' && reply.step === 'POST_LEDGER'
        ? this.owners.inquire(reply.paymentId, 'CAPTURE')
        : null,
    ]);

    const result = await this.uow.transaction(async (tx) => {
      const payment = await tx.lockPayment(reply.paymentId);
      const saga = await tx.lockSaga(reply.paymentId);
      if (!payment || !saga) {
        await tx.quarantine(reply, digest, 'PARTICIPANT_PAYMENT_OR_SAGA_MISSING');
        return 'CONFLICT';
      }
      if (!saga.expectsParticipantReply(reply)) return 'STALE';

      const confirmed =
        reply.outcome === 'SUCCESS'
          ? confirmsParticipantEffect(payment, reply, evidence)
          : reply.step !== 'RESERVE' || evidence === null;
      const verifiedCapture =
        reply.outcome !== 'SUCCESS' ||
        reply.step !== 'POST_LEDGER' ||
        confirmsReservationState(payment, accountCapture, 'CAPTURED');
      if (!confirmed || !verifiedCapture || !this.isAuthorized(payment, reply)) {
        await tx.quarantine(reply, digest, 'PARTICIPANT_EFFECT_NOT_PROVEN');
        return 'CONFLICT';
      }

      const receipt = await tx.receive(reply, digest);
      if (receipt === 'CONFLICT') {
        await tx.quarantine(reply, digest, 'PARTICIPANT_REPLY_ID_CONFLICT');
        return 'CONFLICT';
      }
      if (receipt === 'REPLAY') return 'REPLAY';

      const now = await tx.now();
      if (reply.outcome === 'FAILED') {
        if (reply.step === 'RESERVE') {
          await this.fail(payment, saga, tx, 'RESERVE_FAILED_' + reply.code, false, now);
        } else {
          saga.retryParticipant(now, 3000);
          await tx.saveSaga(saga);
        }
        return 'APPLIED';
      }

      switch (reply.step) {
        case 'RESERVE': {
          const acceptUntil = new Date(now.getTime() + this.universityWindowSeconds * 1000);
          const submission: UniversitySubmission = {
            obligationId: payment.obligationId,
            expectedVersion: payment.obligationVersion,
            amountVnd: payment.amountVnd.toString(),
            currency: 'VND',
            acceptUntil: acceptUntil.toISOString(),
          };
          payment.placeHold(acceptUntil, submission, this.fingerprint(payment.id, submission));
          saga.recordReservationConfirmed(now);
          await tx.savePayment(payment);
          await tx.saveSaga(saga);
          await tx.append(PaymentOutboxEventFactory.holdPlaced(payment, acceptUntil));
          return 'WAKE_UNIVERSITY';
        }
        case 'CAPTURE':
          saga.recordCaptureConfirmed(now);
          await tx.append(
            prepareSagaCommand(this.encode, payment, saga, { step: 'POST_LEDGER' }, now).event,
          );
          await tx.saveSaga(saga);
          return 'APPLIED';
        case 'POST_LEDGER':
          if (evidence?.kind !== 'JOURNAL')
            throw new Error('Validated ledger effect has no journal');
          await recordPostedPayment(tx, payment, saga, accountCapture, evidence, this.bankId, now);
          return 'APPLIED';
        case 'RELEASE':
          await this.fail(
            payment,
            saga,
            tx,
            payment.authorizedUniversityReleaseReason(this.bankId)!,
            true,
            now,
          );
          return 'APPLIED';
      }
    });
    if (result === 'WAKE_UNIVERSITY') this.wake?.notifyRunnable('university', reply.paymentId);
    return result !== 'CONFLICT';
  }

  private isAuthorized(payment: Payment, reply: ParticipantReply): boolean {
    switch (reply.step) {
      case 'RESERVE':
        return payment.canConfirmReservation();
      case 'CAPTURE':
      case 'POST_LEDGER':
        return payment.hasBoundUniversityAcceptance(this.bankId);
      case 'RELEASE':
        return payment.authorizedUniversityReleaseReason(this.bankId) !== null;
    }
  }

  private async fail(
    payment: Payment,
    saga: PaymentSaga,
    tx: SagaReplyTransaction,
    reason: string,
    releasedHold: boolean,
    now: Date,
  ): Promise<void> {
    payment.markFailed(reason, now);
    saga.fail(reason, now);
    await tx.savePayment(payment);
    await tx.releaseGuard(payment.id);
    await tx.saveSaga(saga);
    await tx.append(PaymentOutboxEventFactory.failed(payment, reason, releasedHold, now));
  }
}
