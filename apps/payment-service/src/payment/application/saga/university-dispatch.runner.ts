import { StaleWorkerError, type PaymentSaga } from '../../domain';
import { ApplyUniversityOutcomeCommand } from '../commands/apply-university-outcome/apply-university-outcome.command';
import type { ApplyUniversityOutcomeHandler } from '../commands/apply-university-outcome/apply-university-outcome.handler';
import type {
  PaymentRepositoryPort,
  PaymentSagaRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../ports/payment.ports';
import type {
  UniversityGatewayPort,
  UniversityObservation,
} from '../ports/university-gateway.port';

export class UniversityDispatchRunner {
  constructor(
    private readonly payments: Pick<PaymentRepositoryPort, 'findById'>,
    private readonly sagas: PaymentSagaRepositoryPort,
    private readonly uow: PaymentUnitOfWorkPort,
    private readonly gateway: UniversityGatewayPort,
    private readonly applyOutcome: ApplyUniversityOutcomeHandler,
    private readonly maxAttempts: number,
  ) {}

  async dispatchSaga(saga: PaymentSaga): Promise<boolean> {
    if (!saga.awaitsUniversityEvidence() || !saga.isRunnable()) return false;
    try {
      return await this.observe(saga);
    } catch (error) {
      if (error instanceof StaleWorkerError) return false;
      throw error;
    }
  }

  private async observe(saga: PaymentSaga): Promise<boolean> {
    const payment = await this.payments.findById(saga.id);
    const request = payment?.universityRequest();
    if (!request) {
      await this.defer(saga, 'MISSING_UNIVERSITY_REQUEST');
      return false;
    }

    const dispatching = saga.currentStep === 'DISPATCH_UNIVERSITY';
    const due = Date.now() >= Date.parse(request.body.acceptUntil);
    let observation: UniversityObservation | null;
    try {
      if (dispatching && !due) {
        observation = await this.gateway.submitPayment(request);
      } else {
        observation = await this.gateway.inquirePayment(saga.id);
        if (
          due &&
          (!observation || observation.outcome === 'QUEUED' || observation.outcome === 'UNRESOLVED')
        ) {
          observation = await this.gateway.closePayment(request);
        } else if (!observation && !due) {
          observation = await this.gateway.submitPayment(request);
        }
      }
    } catch (error) {
      console.warn(
        'University observation unavailable for ' + saga.id,
        error instanceof Error ? error.message : 'unknown error',
      );
      await this.defer(
        saga,
        due && saga.attempts >= this.maxAttempts ? 'UNIVERSITY_UNAVAILABLE' : null,
      );
      return false;
    }

    if (!observation || observation.outcome === 'QUEUED' || observation.outcome === 'UNRESOLVED') {
      await this.defer(
        saga,
        due && saga.attempts >= this.maxAttempts ? 'UNIVERSITY_OUTCOME_UNRESOLVED' : null,
      );
      return false;
    }

    const result = await this.applyOutcome.execute(
      new ApplyUniversityOutcomeCommand(saga.id, observation, {
        kind: 'WORKER',
        claimToken: saga.heldClaimToken,
      }),
    );
    if (result === 'CONFLICT') {
      await this.defer(saga, 'UNIVERSITY_EVIDENCE_CONFLICT');
      return false;
    }
    return result === 'APPLIED' || result === 'REPLAY';
  }

  private async defer(saga: PaymentSaga, stallReason: string | null): Promise<void> {
    await this.uow.transaction(async (tx) => {
      if (stallReason) saga.markStalled(stallReason);
      else {
        if (saga.currentStep === 'DISPATCH_UNIVERSITY') saga.transitionTo('AWAIT_UNIVERSITY');
        saga.scheduleRetry(2000);
      }
      await this.sagas.update(saga, tx);
    });
  }
}
