import type {
  Admission,
  ConfirmationUnitOfWork,
} from '../../ports/transactions/confirmation.unit-of-work.port';
import { processConfirmationSubmission } from '../submit-confirmation/confirmation-admission';
import type { CloseConfirmationCommand } from './close-confirmation.command';

export class CloseConfirmationHandler {
  constructor(private readonly uow: ConfirmationUnitOfWork) {}

  execute({ bankId, paymentId, submission }: CloseConfirmationCommand): Promise<Admission> {
    return processConfirmationSubmission(this.uow, {
      bankId,
      paymentId,
      submission,
      close: true,
    });
  }
}
