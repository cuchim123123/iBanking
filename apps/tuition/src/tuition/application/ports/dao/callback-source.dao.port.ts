import type { ConfirmationEvidence } from '../../../domain/confirmation-operation';

export const CALLBACK_SOURCE_PORT = Symbol('CALLBACK_SOURCE_PORT');

export interface CallbackSourcePort {
  loadPendingCallback(
    paymentId: string,
  ): Promise<{ eventId: string; result: ConfirmationEvidence } | null>;
}
