import { DomainInvariantViolation } from './domain-error';
import type { Submission } from '@ibanking/contracts/settlement';
import type { TuitionObligation } from './tuition-obligation';
import { TuitionFee } from './tuition-fee';

export type TerminalDecision =
  | { readonly outcome: 'ACCEPTED'; readonly settlementId: string }
  | {
      readonly outcome: 'REJECTED';
      readonly code:
        | 'ALREADY_PAID'
        | 'OBLIGATION_CHANGED'
        | 'OBLIGATION_NOT_FOUND'
        | 'INELIGIBLE';
    }
  | { readonly outcome: 'CLOSED'; readonly code: 'ACCEPTANCE_WINDOW_ELAPSED' };

export interface ConfirmationOperationProps {
  readonly bankId: string;
  readonly paymentId: string;
  readonly fingerprint: string;
  readonly acceptUntil: Date | string;
  readonly requestEnvelope: Submission;
  readonly result?: TerminalDecision | null;
}

export type DecisionOutcome =
  | { readonly kind: 'ALREADY_TERMINAL'; readonly result: TerminalDecision }
  | { readonly kind: 'DECIDED'; readonly result: TerminalDecision };

/**
 * Rich Domain Aggregate Root for a University Settlement Confirmation Operation.
 * Encapsulates the settlement window, idempotency fingerprint, and "Tell, Don't Ask" decision logic.
 */
export class ConfirmationOperation {
  private readonly _bankId: string;
  private readonly _paymentId: string;
  private readonly _fingerprint: string;
  private readonly _acceptUntil: Date;
  private readonly _requestEnvelope: Submission;
  private _result: TerminalDecision | null;

  private constructor(
    bankId: string,
    paymentId: string,
    fingerprint: string,
    acceptUntil: Date,
    requestEnvelope: Submission,
    result: TerminalDecision | null,
  ) {
    if (!bankId || bankId.trim().length === 0) {
      throw new DomainInvariantViolation('Bank ID must not be empty');
    }
    if (!paymentId || paymentId.trim().length === 0) {
      throw new DomainInvariantViolation('Payment ID must not be empty');
    }
    if (!fingerprint || fingerprint.trim().length === 0) {
      throw new DomainInvariantViolation('Operation fingerprint must not be empty');
    }
    this._bankId = bankId;
    this._paymentId = paymentId;
    this._fingerprint = fingerprint;
    this._acceptUntil = acceptUntil;
    this._requestEnvelope = { ...requestEnvelope };
    this._result = result ? { ...result } : null;
  }

  public static reconstitute(props: ConfirmationOperationProps): ConfirmationOperation {
    const acceptUntil =
      props.acceptUntil instanceof Date
        ? props.acceptUntil
        : new Date(props.acceptUntil);

    return new ConfirmationOperation(
      props.bankId,
      props.paymentId,
      props.fingerprint,
      acceptUntil,
      props.requestEnvelope,
      props.result ?? null,
    );
  }

  public static start(props: {
    bankId: string;
    paymentId: string;
    fingerprint: string;
    acceptUntil: Date | string;
    requestEnvelope: Submission;
  }): ConfirmationOperation {
    return ConfirmationOperation.reconstitute({
      ...props,
      result: null,
    });
  }

  get bankId(): string {
    return this._bankId;
  }

  get paymentId(): string {
    return this._paymentId;
  }

  get fingerprint(): string {
    return this._fingerprint;
  }

  get acceptUntil(): Date {
    return new Date(this._acceptUntil);
  }

  get requestEnvelope(): Submission {
    return { ...this._requestEnvelope };
  }

  get result(): TerminalDecision | null {
    return this._result ? { ...this._result } : null;
  }

  get isTerminal(): boolean {
    return this._result !== null;
  }

  /**
   * "Tell, Don't Ask" domain method to execute settlement decision.
   * Enforces acceptance window cutoff, obligation existence, double-payment prevention (INV-002),
   * and agreement match (version and amount).
   */
  public decide(
    obligation: TuitionObligation | null,
    now: Date,
    settlementIdGenerator: () => string,
  ): DecisionOutcome {
    if (this._result !== null) {
      return { kind: 'ALREADY_TERMINAL', result: { ...this._result } };
    }

    if (now.getTime() >= this._acceptUntil.getTime()) {
      const closedResult: TerminalDecision = {
        outcome: 'CLOSED',
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
      };
      this._result = closedResult;
      return { kind: 'DECIDED', result: closedResult };
    }

    if (!obligation) {
      const rejectedResult: TerminalDecision = {
        outcome: 'REJECTED',
        code: 'OBLIGATION_NOT_FOUND',
      };
      this._result = rejectedResult;
      return { kind: 'DECIDED', result: rejectedResult };
    }

    if (!obligation.isPayable()) {
      const rejectedResult: TerminalDecision = {
        outcome: 'REJECTED',
        code: 'ALREADY_PAID',
      };
      this._result = rejectedResult;
      return { kind: 'DECIDED', result: rejectedResult };
    }

    const expectedFee = TuitionFee.from(this._requestEnvelope.amountVnd);
    if (!obligation.matches(this._requestEnvelope.expectedVersion, expectedFee)) {
      const rejectedResult: TerminalDecision = {
        outcome: 'REJECTED',
        code: 'OBLIGATION_CHANGED',
      };
      this._result = rejectedResult;
      return { kind: 'DECIDED', result: rejectedResult };
    }

    // Obligation is valid, open, and matching. Transition obligation and accept operation.
    obligation.markPaid();
    const settlementId = settlementIdGenerator();
    const acceptedResult: TerminalDecision = {
      outcome: 'ACCEPTED',
      settlementId,
    };
    this._result = acceptedResult;
    return { kind: 'DECIDED', result: acceptedResult };
  }
}
