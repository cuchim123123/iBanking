import type { ConfirmationEvidence } from '../../../domain/confirmation-operation';

export const CALLBACK_PORT = Symbol('CALLBACK_PORT');

export interface CallbackPort {
  deliver(message: { eventId: string; result: ConfirmationEvidence }): Promise<void>;
}
