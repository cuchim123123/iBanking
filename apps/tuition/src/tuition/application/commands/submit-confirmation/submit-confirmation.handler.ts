import type {
  Admission,
  ConfirmationUnitOfWork,
} from '../../ports/transactions/confirmation.unit-of-work.port';
import { processConfirmationSubmission } from './confirmation-admission';
import type { SubmitConfirmationCommand } from './submit-confirmation.command';

export class SubmitConfirmationHandler {
  constructor(private readonly uow: ConfirmationUnitOfWork) {}

  execute({ bankId, paymentId, submission }: SubmitConfirmationCommand): Promise<Admission> {
    return processConfirmationSubmission(this.uow, {
      bankId,
      paymentId,
      submission,
      close: false,
    });
  }
}
