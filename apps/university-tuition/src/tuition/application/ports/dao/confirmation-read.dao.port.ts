import type { OperationStatus } from '@ibanking/contracts/settlement';

export const CONFIRMATION_READ_PORT = Symbol('CONFIRMATION_READ_PORT');

export interface ConfirmationReadPort {
  inquire(bankId: string, paymentId: string): Promise<OperationStatus | null>;
}
