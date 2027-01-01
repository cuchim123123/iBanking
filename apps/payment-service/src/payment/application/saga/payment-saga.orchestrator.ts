import { StaleWorkerError, type Payment, type PaymentSaga } from '../../domain';
import type { ParticipantEvidence } from '../../domain/participant-evidence';
import type { ParticipantEvidencePort } from '../ports/participant-evidence.port';
import type {
  ObligationGuardRepositoryPort,
  PaymentOutboxPort,
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
  TransactionHandle,
  UniversityClientPort,
} from '../ports/payment.ports';
import type { SagaWorkerPort } from '../ports/saga-worker.port';
import { PaymentOutboxEventFactory } from '../events/payment-outbox-event.factory';
import type { SagaCommandDispatcher } from './saga-command.dispatcher';
import { recordPostedPayment } from './record-posted-payment';

type Observation =
  | {
      kind: 'LOOKUP';
      result: Awaited<ReturnType<UniversityClientPort['lookupObligation']>>;
      obligationId: string;
    }
  | { kind: 'FINALIZE'; capture: ParticipantEvidence | null; journal: ParticipantEvidence | null }
  | { kind: 'DISPATCH'; capture: ParticipantEvidence | null };

export class PaymentSagaOrchestrator {
  constructor(
    private readonly payments: Pick<
      PaymentRepositoryPort,
      'findById' | 'findByIdForUpdate' | 'update'
    >,
    private readonly guards: Pick<ObligationGuardRepositoryPort, 'claim'>,
    private readonly sagas: SagaWorkerPort,
    private readonly outbox: PaymentOutboxPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly university: Pick<UniversityClientPort, 'lookupObligation'>,
    private readonly bankId: string,
    private readonly windowSeconds: number,
    private readonly commands: Pick<SagaCommandDispatcher, 'dispatch'>,
    private readonly maxAttempts: number,
    private readonly owners: ParticipantEvidencePort,
  ) {}

  async executeStepWithSaga(claim: PaymentSaga): Promise<boolean> {
    if (!claim.heldClaimToken || !claim.isRunnable() || claim.awaitsUniversityEvidence())
      return false;
    try {
      // Owner calls can block. Recheck the claim and all authorizations after taking local locks.
      const observation = await this.observe(claim);
      return await this.uow.transaction(async (tx) => {
        const payment = await this.payments.findByIdForUpdate(claim.id, tx);
        const { saga, now } = await this.lockClaim(claim, tx);
        if (!payment) {
          saga.fail('PAYMENT_NOT_FOUND', now);
          await this.sagas.updateClaimed(saga, tx);
          return false;
        }
        if (observation.kind === 'FINALIZE')
          return this.finalize(payment, saga, observation, now, tx);
        if (
          observation.kind === 'LOOKUP' &&
          !(await this.revalidate(payment, saga, observation, now, tx))
        ) {
          await this.sagas.updateClaimed(saga, tx);
          return false;
        }
        const intent = saga.prepareParticipantStep(
          payment,
          this.bankId,
          observation.kind === 'DISPATCH' ? observation.capture : null,
          now,
        );
        if (intent)
          await this.commands.dispatch(
            payment,
            saga,
            intent.step === 'RESERVE'
              ? { step: 'RESERVE', ttlSeconds: this.windowSeconds }
              : intent,
            now,
            tx,
          );
        await this.sagas.updateClaimed(saga, tx);
        return intent !== null;
      });
    } catch (error) {
      if (!(error instanceof StaleWorkerError)) await this.retry(claim, error);
      return false;
    }
  }

  private async observe(claim: PaymentSaga): Promise<Observation> {
    switch (claim.currentStep) {
      case 'REVALIDATE': {
        const payment = await this.payments.findById(claim.id);
        if (!payment) throw new Error('Missing payment during revalidation');
        return {
          kind: 'LOOKUP',
          obligationId: payment.obligationId,
          result: await this.university.lookupObligation(payment.obligationId),
        };
      }
      case 'FINALIZATION': {
        const [capture, journal] = await Promise.all([
          this.owners.inquire(claim.id, 'CAPTURE'),
          this.owners.inquire(claim.id, 'POST_LEDGER'),
        ]);
        return { kind: 'FINALIZE', capture, journal };
      }
      case 'POST_LEDGER':
      case 'AWAITING_LEDGER_REPLY':
        return { kind: 'DISPATCH', capture: await this.owners.inquire(claim.id, 'CAPTURE') };
      default:
        return { kind: 'DISPATCH', capture: null };
    }
  }

  private async lockClaim(claim: PaymentSaga, tx: TransactionHandle) {
    const saga = await this.sagas.findByIdForUpdate(claim.id, tx);
    const now = await this.sagas.now(tx);
    if (
      !saga ||
      saga.currentStep !== claim.currentStep ||
      !saga.ownsClaim(claim.heldClaimToken, claim.version, now)
    )
      throw new StaleWorkerError(claim.id);
    return { saga, now };
  }

  private async revalidate(
    payment: Payment,
    saga: PaymentSaga,
    { result, obligationId }: Extract<Observation, { kind: 'LOOKUP' }>,
    now: Date,
    tx: TransactionHandle,
  ) {
    if (payment.obligationId !== obligationId || !payment.canConfirmReservation()) {
      saga.markStalled('UNVERIFIED_RESERVATION', now);
      return false;
    }
    if (result.kind === 'unavailable') {
      saga.scheduleRetry(3000, now);
      return false;
    }
    const eligibility =
      result.kind === 'missing'
        ? 'INVOICE_NOT_FOUND'
        : payment.revalidateTuition(result.obligation);
    if (
      eligibility === 'ELIGIBLE' &&
      (await this.guards.claim(payment.obligationId, payment.id, tx))
    )
      return true;
    const reason = eligibility === 'ELIGIBLE' ? 'INVOICE_ALREADY_PAID' : eligibility;
    payment.markFailed(reason, now);
    saga.fail(reason, now);
    await this.payments.update(payment, tx);
    await this.outbox.append(PaymentOutboxEventFactory.failed(payment, reason, false, now), tx);
    return false;
  }

  private async finalize(
    payment: Payment,
    saga: PaymentSaga,
    { capture, journal }: Extract<Observation, { kind: 'FINALIZE' }>,
    now: Date,
    tx: TransactionHandle,
  ) {
    if (!payment.canCompleteFromEvidence(capture, journal, this.bankId)) {
      saga.markStalled('UNVERIFIED_LEGACY_JOURNAL', now);
      await this.sagas.updateClaimed(saga, tx);
      return false;
    }
    await recordPostedPayment(
      {
        savePayment: (updated) => this.payments.update(updated, tx),
        saveSaga: (updated) => this.sagas.updateClaimed(updated, tx),
        append: (event) => this.outbox.append(event, tx),
      },
      payment,
      saga,
      capture,
      journal,
      this.bankId,
      now,
    );
    return true;
  }

  private async retry(claim: PaymentSaga, error: unknown) {
    try {
      await this.uow.transaction(async (tx) => {
        const { saga, now } = await this.lockClaim(claim, tx);
        if (saga.attempts >= this.maxAttempts) {
          const message = error instanceof Error ? error.message : 'Unknown failure';
          saga.markStalled('MAX_ATTEMPTS_EXCEEDED:' + message.slice(0, 120), now);
        } else {
          const base = Math.min(15000, 2000 * 2 ** Math.min(4, Math.max(0, saga.attempts - 1)));
          saga.scheduleRetry(base + Math.floor(base * 0.2 * (Math.random() * 2 - 1)), now);
        }
        await this.sagas.updateClaimed(saga, tx);
      });
    } catch (retryError) {
      if (!(retryError instanceof StaleWorkerError)) throw retryError;
    }
  }
}
