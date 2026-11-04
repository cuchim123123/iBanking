import type { Callback, OperationStatus, TerminalResult } from '../../../../../../packages/contracts/settlement';
import type { TuitionResult } from '../../../tuition-lookup/application/ports/tuition-read.port';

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

export interface SettlementPort {
  awaitingHold(paymentId: string): Promise<HoldRequest | null>;
  failBeforeHold(paymentId: string, code: string): Promise<void>;
  reserve(paymentId: string): Promise<void>;
  permitDispatch(paymentId: string): Promise<Dispatch | null>;
  apply(result: TerminalResult, callback?: Callback): Promise<boolean>;
  receipt(paymentId: string): Promise<{ email: string; amount: string } | null>;
}

export interface UniversitySettlementPort {
  lookupObligation(obligationId: string): Promise<TuitionResult>;
  resolve(dispatch: Dispatch): Promise<OperationStatus | null>;
}

export interface ReceiptMailPort {
  sendReceipt(recipient: string, paymentId: string, amountVnd: string): Promise<void>;
}
