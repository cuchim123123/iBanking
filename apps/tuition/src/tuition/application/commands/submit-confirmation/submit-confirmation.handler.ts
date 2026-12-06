import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import {
  processConfirmationSubmission,
  type Admission,
  type ConfirmationFingerprint,
} from './confirmation-admission';
import type { SubmitConfirmationCommand } from './submit-confirmation.command';

export class SubmitConfirmationHandler {
  constructor(
    private readonly uow: ConfirmationUnitOfWork,
    private readonly hashRequest: ConfirmationFingerprint,
  ) {}

  execute({ bankId, paymentId, submission }: SubmitConfirmationCommand): Promise<Admission> {
    return processConfirmationSubmission(this.uow, this.hashRequest, {
      bankId,
      paymentId,
      submission,
      close: false,
    });
  }
}
