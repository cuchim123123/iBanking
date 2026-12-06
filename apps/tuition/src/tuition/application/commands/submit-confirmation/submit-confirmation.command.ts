import type { ConfirmationRequest } from '../../../domain/confirmation-operation';

export class SubmitConfirmationCommand {
  constructor(
    readonly bankId: string,
    readonly paymentId: string,
    readonly submission: ConfirmationRequest,
  ) {}
}
