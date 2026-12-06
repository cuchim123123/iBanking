import type {
  ConfirmationEvidence,
  ConfirmationOperation,
  TerminalDecision,
} from '../../../domain/confirmation-operation';
import type { TuitionObligation } from '../../../domain/tuition-obligation';

export const CONFIRMATION_UOW_PORT = Symbol('CONFIRMATION_UOW_PORT');

export interface LockedConfirmationOperation {
  readonly operation: ConfirmationOperation;
  readonly terminalResult: ConfirmationEvidence | null;
}

export interface ConfirmationSubmissionContext {
  now(): Promise<Date>;
  findLocked(): Promise<LockedConfirmationOperation | null>;
  insertNew(operation: ConfirmationOperation): Promise<void>;
  enqueueDecision(): Promise<void>;
  finish(now: Date, decision: TerminalDecision): Promise<ConfirmationEvidence>;
}

export interface ConfirmationDecisionContext {
  loadOperation(): Promise<ConfirmationOperation | null>;
  lockObligation(obligationId: string): Promise<TuitionObligation | null>;
  /** Samples authoritative time after the operation and obligation lock attempts. */
  decisionTime(): Promise<Date>;
  markObligationPaid(
    obligation: TuitionObligation,
    acceptedAt: Date,
    settlementId: string,
  ): Promise<void>;
  finish(now: Date, decision: TerminalDecision): Promise<ConfirmationEvidence>;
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
