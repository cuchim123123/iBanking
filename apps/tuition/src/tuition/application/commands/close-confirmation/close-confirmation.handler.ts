import type { ConfirmationUnitOfWork } from '../../ports/transactions/confirmation.unit-of-work.port';
import {
  processConfirmationSubmission,
  type Admission,
  type ConfirmationFingerprint,
} from '../submit-confirmation/confirmation-admission';
import type { CloseConfirmationCommand } from './close-confirmation.command';

export class CloseConfirmationHandler {
  constructor(
    private readonly uow: ConfirmationUnitOfWork,
    private readonly hashRequest: ConfirmationFingerprint,
  ) {}

  execute({ bankId, paymentId, submission }: CloseConfirmationCommand): Promise<Admission> {
    return processConfirmationSubmission(this.uow, this.hashRequest, {
      bankId,
      paymentId,
      submission,
      close: true,
    });
  }
}
