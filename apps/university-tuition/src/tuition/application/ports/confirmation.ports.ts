import type { OperationStatus, TerminalResult } from '@ibanking/contracts/settlement';
import type { ConfirmationOperation, TerminalDecision } from '../../domain/confirmation-operation';
import type { TuitionObligation } from '../../domain/tuition-obligation';

export type Admission =
  OperationStatus | { error: 'TOO_EARLY' | 'IDEMPOTENCY_CONFLICT' | 'INVALID_WINDOW' };

export const CONFIRMATION_READ_PORT = Symbol('CONFIRMATION_READ_PORT');
export const CONFIRMATION_UOW_PORT = Symbol('CONFIRMATION_UOW_PORT');
export const CALLBACK_SOURCE_PORT = Symbol('CALLBACK_SOURCE_PORT');
export const CALLBACK_PORT = Symbol('CALLBACK_PORT');

export interface ConfirmationReadPort {
  inquire(bankId: string, paymentId: string): Promise<OperationStatus | null>;
}

export interface LockedConfirmationOperation {
  readonly operation: ConfirmationOperation;
  readonly terminalResult: TerminalResult | null;
}

export interface ConfirmationSubmissionContext {
  now(): Promise<Date>;
  findLocked(): Promise<LockedConfirmationOperation | null>;
  insertNew(operation: ConfirmationOperation): Promise<void>;
  enqueueDecision(): Promise<void>;
  finish(now: Date, decision: TerminalDecision): Promise<TerminalResult>;
}

export interface ConfirmationDecisionContext {
  now(): Promise<Date>;
  loadOperation(): Promise<ConfirmationOperation | null>;
  lockObligation(obligationId: string): Promise<TuitionObligation | null>;
  markObligationPaid(
    obligation: TuitionObligation,
    acceptedAt: Date,
    settlementId: string,
  ): Promise<void>;
  finish(now: Date, decision: TerminalDecision): Promise<TerminalResult>;
}

export interface ConfirmationUnitOfWork {
  maxWindowSeconds(): number;
  inSubmissionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationSubmissionContext) => Promise<T>,
  ): Promise<T>;
  inDecisionTransaction<T>(
    bankId: string,
    paymentId: string,
    work: (context: ConfirmationDecisionContext) => Promise<T>,
  ): Promise<T>;
}

export interface CallbackSourcePort {
  loadPendingCallback(
    paymentId: string,
  ): Promise<{ eventId: string; result: TerminalResult } | null>;
}

export interface CallbackPort {
  deliver(message: { eventId: string; result: TerminalResult }): Promise<void>;
}
