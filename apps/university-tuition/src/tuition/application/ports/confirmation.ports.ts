import type { OperationStatus, Submission, TerminalResult } from '@ibanking/contracts/settlement';

export type Admission =
  OperationStatus | { error: 'TOO_EARLY' | 'IDEMPOTENCY_CONFLICT' | 'INVALID_WINDOW' };

export const CONFIRMATION_READ_PORT = Symbol('CONFIRMATION_READ_PORT');
export const CONFIRMATION_PORT = Symbol('CONFIRMATION_PORT');
export const CALLBACK_PORT = Symbol('CALLBACK_PORT');

export interface ConfirmationReadPort {
  inquire(bankId: string, paymentId: string): Promise<OperationStatus | null>;
}

export interface ConfirmationPort {
  submit(bankId: string, paymentId: string, body: Submission, close: boolean): Promise<Admission>;
  decide(paymentId: string): Promise<void>;
  callback(paymentId: string): Promise<{ eventId: string; result: TerminalResult } | null>;
}

export interface CallbackPort {
  deliver(message: { eventId: string; result: TerminalResult }): Promise<void>;
}
