import type { OperationStatus, TerminalResult } from '@ibanking/contracts/settlement';
import type { TuitionResult } from '../../../tuition-lookup/application/ports/tuition-read.port';
import { Money } from '../../domain/money';
import type { Payment, SettlementConflict, SettlementTransition } from '../../domain/payment';

export const PAYMENT_HOLD_PORT = Symbol('PAYMENT_HOLD_PORT');
export const PAYMENT_DISPATCH_PORT = Symbol('PAYMENT_DISPATCH_PORT');
export const RECEIPT_READ_PORT = Symbol('RECEIPT_READ_PORT');
export const FINALIZATION_UOW_PORT = Symbol('FINALIZATION_UOW_PORT');
export const UNIVERSITY_SETTLEMENT_PORT = Symbol('UNIVERSITY_SETTLEMENT_PORT');
export const RECEIPT_MAIL_PORT = Symbol('RECEIPT_MAIL_PORT');

export interface HoldRequest {
  paymentId: string;
  obligationId: string;
  amountVnd: string;
  version: string;
}

export interface Dispatch {
  paymentId: string;
  payload: string;
  requestFingerprint: string;
  acceptUntil: Date;
}

export type EvidenceContext =
  | { source: 'CALLBACK'; eventId: string }
  | { source: 'INQUIRY' | 'EXPORT'; expectedPaymentId: string };

export interface PaymentHoldContext {
  lockPayment(): Promise<Payment | null>;
  claimObligationGuard(obligationId: string): Promise<boolean>;
  reserveFunds(amountVnd: string): Promise<boolean>;
  releaseObligationGuard(): Promise<void>;
  acceptUntilDeadline(): Promise<Date>;
  saveHeld(payment: Payment, envelope: ReturnType<Payment['placeHold']>): Promise<void>;
  saveFailed(payment: Payment): Promise<void>;
}

export interface PaymentHoldPort {
  awaitingHold(paymentId: string): Promise<Payment | null>;
  withHoldTransaction<T>(
    paymentId: string,
    work: (context: PaymentHoldContext) => Promise<T>,
  ): Promise<T>;
}

export interface PaymentDispatchPort {
  permitDispatch(paymentId: string): Promise<Dispatch | null>;
}

export interface ReceiptReadPort {
  findReceiptTarget(paymentId: string): Promise<{ email: string; amount: string } | null>;
}

export interface FinalizationContext {
  loadPayment(): Promise<Payment | null>;
  recordCallback(eventId: string): Promise<boolean>;
  activeHoldAmount(): Promise<Money | null>;
  persist(transition: SettlementTransition): Promise<boolean>;
  completeResolve(): Promise<void>;
  quarantine(reason: SettlementConflict): Promise<false>;
}

export interface PaymentFinalizationUnitOfWork {
  finalize<T>(
    result: TerminalResult,
    evidence: EvidenceContext,
    work: (context: FinalizationContext) => Promise<T>,
  ): Promise<T>;
}

export interface UniversitySettlementPort {
  lookupObligation(obligationId: string): Promise<TuitionResult>;
  resolve(dispatch: Dispatch): Promise<{ result: OperationStatus | null; retryAfterMs?: number }>;
}

export interface ReceiptMailPort {
  sendReceipt(recipient: string, paymentId: string, amountVnd: string): Promise<void>;
}
