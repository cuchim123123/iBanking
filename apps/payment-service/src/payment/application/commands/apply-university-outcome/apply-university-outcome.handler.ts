import type { SagaWorkerPort } from '../../ports/saga-worker.port';
import { PaymentOutboxEventFactory } from '../../events/payment-outbox-event.factory';
import type {
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
  UniversityInboxPort,
} from '../../ports/payment.ports';
import type { SagaCommandDispatcher } from '../../saga/saga-command.dispatcher';
import type { ApplyUniversityOutcomeCommand } from './apply-university-outcome.command';

export type UniversityOutcomeApplication = 'APPLIED' | 'REPLAY' | 'CONFLICT' | 'STALE_CLAIM';

export class ApplyUniversityOutcomeHandler {
  constructor(
    private readonly payments: Pick<PaymentRepositoryPort, 'findByIdForUpdate' | 'update'>,
    private readonly sagas: SagaWorkerPort & Pick<PaymentSagaRepositoryPort, 'update'>,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly inbox: UniversityInboxPort,
    private readonly commands: Pick<SagaCommandDispatcher, 'dispatch'>,
    private readonly outbox: PaymentOutboxPort,
    private readonly bankId: string,
  ) {}

  execute({
    paymentId,
    evidence,
    source,
  }: ApplyUniversityOutcomeCommand): Promise<UniversityOutcomeApplication> {
    return this.uow.transaction(async (tx) => {
      const payment = await this.payments.findByIdForUpdate(paymentId, tx);
      if (!payment) return 'CONFLICT';
      const saga = await this.sagas.findByIdForUpdate(paymentId, tx);
      if (!saga) return 'CONFLICT';
      const now = await this.sagas.now(tx);

      if (source.kind === 'WORKER' && !saga.ownsClaim(source.claimToken, source.version, now))
        return 'STALE_CLAIM';

      if (
        source.kind === 'OPERATOR_RECOVERY' &&
        saga.claimToken &&
        saga.leaseUntil &&
        saga.leaseUntil > now
      ) {
        return 'STALE_CLAIM';
      }

      const outcome = payment.recordUniversityEvidence(
        evidence,
        this.bankId,
        saga.awaitsUniversityEvidence(),
      );
      if (outcome === 'CONFLICT') return outcome;
      if (source.kind === 'CALLBACK') {
        const result = await this.inbox.record(source.eventId, payment.id, evidence, tx);
        if (result === 'CONFLICT' || (result === 'REPLAY' && outcome !== 'REPLAY'))
          return 'CONFLICT';
      }
      if (outcome === 'REPLAY') return outcome;

      saga.applyUniversityDecision(evidence, now);
      await this.payments.update(payment, tx);
      if (evidence.outcome === 'ACCEPTED') {
        await this.outbox.append(
          PaymentOutboxEventFactory.universityConfirmed(payment, evidence.settlementId, now),
          tx,
        );
        await this.commands.dispatch(payment, saga, { step: 'CAPTURE' }, now, tx);
      } else {
        await this.commands.dispatch(
          payment,
          saga,
          { step: 'RELEASE', reason: evidence.code },
          now,
          tx,
        );
      }
      if (source.kind === 'WORKER') await this.sagas.updateClaimed(saga, tx);
      else await this.sagas.update(saga, tx);
      return 'APPLIED';
    });
  }
}
