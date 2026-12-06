import type { ConfirmationRequest } from '../../../domain/confirmation-operation';

export class CloseConfirmationCommand {
  constructor(
    readonly bankId: string,
    readonly paymentId: string,
    readonly submission: ConfirmationRequest,
  ) {}
}
