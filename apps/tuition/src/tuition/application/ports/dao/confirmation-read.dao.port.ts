import type { ConfirmationStatus } from '../../../domain/confirmation-operation';

export const CONFIRMATION_READ_PORT = Symbol('CONFIRMATION_READ_PORT');

export interface ConfirmationReadPort {
  inquire(bankId: string, paymentId: string): Promise<ConfirmationStatus | null>;
}
