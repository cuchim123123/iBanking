import { DomainInvariantViolation } from '../errors/domain-error';
import { Money } from '../value-objects/money.vo';
import { evaluateOtp } from '../policies/otp.policy';
import type {
  AuthorizedTuition,
  ChallengeProps,
  DispatchProps,
  PayableTuition,
  PaymentProps,
  PaymentStatus,
  SettlementConflict,
  SettlementTransition,
  UniversityEvidence,
  VerificationDecision,
} from '../types/payment.types';

export type {
  AuthorizedTuition,
  ChallengeProps,
  DispatchProps,
  PayableTuition,
  PaymentProps,
  PaymentStatus,
  SettlementConflict,
  SettlementTransition,
  UniversityEvidence,
  VerificationDecision,
};

/**
 * Rich Domain Aggregate Root for Banking Payments.
 * Strictly encapsulates invariants, financial amounts via Money VO,
 * and state transitions under "Tell, Don't Ask".
 */
export class Payment {
  private readonly _id: string;
  private _status: PaymentStatus;
  private _failureCode: string | null;
  private readonly _tuition: AuthorizedTuition;
  private _challenge: {
    readonly id: string;
    readonly expiresAt: Date;
    readonly failedAttempts: number;
    readonly status: 'ACTIVE' | 'EXPIRED' | 'LOCKED' | 'CONSUMED';
  } | null;
  private _dispatch: {
    readonly permitted: boolean;
    readonly fingerprint: string | null;
    readonly terminal: UniversityEvidence | null;
  } | null;

  private constructor(
    id: string,
    status: PaymentStatus,
    failureCode: string | null,
    tuition: AuthorizedTuition,
    challenge: PaymentProps['challenge'],
    dispatch: PaymentProps['dispatch'],
  ) {
    this._id = id;
    this._status = status;
    this._failureCode = failureCode;
    this._tuition = tuition;
    this._challenge = challenge
      ? {
          id: challenge.id,
          expiresAt: new Date(challenge.expiresAt),
          failedAttempts: challenge.failedAttempts,
          status: challenge.status,
        }
      : null;
    this._dispatch = dispatch
      ? {
          permitted: dispatch.permitted,
          fingerprint: dispatch.fingerprint,
          terminal: dispatch.terminal ? { ...dispatch.terminal } : null,
        }
      : null;
  }

  public static reconstitute(props: PaymentProps): Payment {
    const money = Money.from(props.tuition.amountVnd);
    if (money.isZero()) {
      throw new DomainInvariantViolation('Tuition payment amount must be positive (> 0)');
    }
    const tuition: AuthorizedTuition = {
      obligationId: props.tuition.obligationId,
      ...(props.tuition.studentId ? { studentId: props.tuition.studentId } : {}),
      amount: money,
      amountVnd: money.toString(),
      version: props.tuition.version,
    };
    return new Payment(
      props.id,
      props.status,
      props.failureCode,
      tuition,
      props.challenge,
      props.dispatch,
    );
  }

  public static start(
    id: string,
    tuition: { obligationId: string; studentId?: string; amountVnd: string; version: string },
  ): Payment {
    return Payment.reconstitute({
      id,
      tuition,
      status: 'PENDING_OTP',
      failureCode: null,
      challenge: null,
      dispatch: null,
    });
  }

  get id(): string {
    return this._id;
  }

  get obligationId(): string {
    return this._tuition.obligationId;
  }

  get studentId(): string | undefined {
    return this._tuition.studentId;
  }

  get version(): string {
    return this._tuition.version;
  }

  get amount(): Money {
    return this._tuition.amount;
  }

  get amountVnd(): string {
    return this._tuition.amountVnd;
  }

  get status(): PaymentStatus {
    return this._status;
  }

  get failureCode(): string | null {
    return this._failureCode;
  }

  public revalidateTuition(
    current: PayableTuition | null,
  ): 'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED' {
    if (this._status !== 'PROCESSING') {
      throw new DomainInvariantViolation('Only an authorized payment can revalidate tuition');
    }
    if (!current) {
      return 'INVOICE_NOT_FOUND';
    }
    if (current.status === 'PAID') {
      return 'INVOICE_ALREADY_PAID';
    }

    const currentAmount =
      current.amount instanceof Money
        ? current.amount
        : current.amountVnd !== undefined
          ? Money.from(current.amountVnd)
          : null;
    if (!currentAmount) {
      return 'OBLIGATION_CHANGED';
    }
    const isMatching =
      current.obligationId === this._tuition.obligationId &&
      currentAmount.equals(this._tuition.amount) &&
      current.version === this._tuition.version;

    return isMatching ? 'ELIGIBLE' : 'OBLIGATION_CHANGED';
  }

  public holdRequest(): AuthorizedTuition | null {
    return this._status === 'PROCESSING' ? { ...this._tuition } : null;
  }

  public placeHold(deadline: Date) {
    const tuition = this.holdRequest();
    if (!tuition) {
      throw new DomainInvariantViolation('Only an authorized payment can place a hold');
    }
    this._status = 'AWAITING_UNIVERSITY';
    return {
      obligationId: tuition.obligationId,
      expectedVersion: tuition.version,
      amountVnd: tuition.amountVnd,
      currency: 'VND' as const,
      acceptUntil: deadline.toISOString(),
    };
  }

  public declineHold(
    reason: 'GUARD_OCCUPIED' | 'BALANCE_UNAVAILABLE',
  ): 'OBLIGATION_IN_PROGRESS' | 'INSUFFICIENT_FUNDS' {
    if (!this.holdRequest()) {
      throw new DomainInvariantViolation('Only an authorized payment can decline a hold');
    }
    const code = reason === 'GUARD_OCCUPIED' ? 'OBLIGATION_IN_PROGRESS' : 'INSUFFICIENT_FUNDS';
    this._status = 'FAILED';
    this._failureCode = code;
    return code;
  }

  public failBeforeHold(
    reason: 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED',
  ): 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED' {
    if (!this.holdRequest()) {
      throw new DomainInvariantViolation('Only an authorized payment can fail before hold');
    }
    this._status = 'FAILED';
    this._failureCode = reason;
    return reason;
  }

  public assessUniversityOutcome(
    result: UniversityEvidence,
  ):
    | 'REPLAY'
    | 'PENDING'
    | 'IDENTITY_MISMATCH'
    | 'DISPATCH_NOT_PERMITTED'
    | 'FINGERPRINT_MISMATCH'
    | 'TERMINAL_MISMATCH' {
    if (result.paymentId.toLowerCase() !== this._id.toLowerCase()) {
      return 'IDENTITY_MISMATCH';
    }
    const dispatch = this._dispatch;
    if (!dispatch?.permitted) {
      return 'DISPATCH_NOT_PERMITTED';
    }
    if (result.requestFingerprint !== dispatch.fingerprint) {
      return 'FINGERPRINT_MISMATCH';
    }
    if (this._status === 'AWAITING_UNIVERSITY') {
      return 'PENDING';
    }
    const previous = dispatch.terminal;
    if (
      !previous ||
      previous.outcome !== result.outcome ||
      previous.recordedAt !== result.recordedAt ||
      previous.paymentId !== result.paymentId ||
      previous.bankId !== result.bankId ||
      previous.requestFingerprint !== result.requestFingerprint
    ) {
      return 'TERMINAL_MISMATCH';
    }

    const matches =
      previous.outcome === 'ACCEPTED' && result.outcome === 'ACCEPTED'
        ? previous.settlementId === result.settlementId
        : previous.outcome !== 'ACCEPTED' &&
          result.outcome !== 'ACCEPTED' &&
          previous.code === result.code;

    return matches ? 'REPLAY' : 'TERMINAL_MISMATCH';
  }

  public settle(
    result: UniversityEvidence,
    heldAmount: Money | string | null,
  ): SettlementTransition | 'HOLD_MISMATCH' {
    if (this.assessUniversityOutcome(result) !== 'PENDING') {
      throw new DomainInvariantViolation('Payment cannot settle this outcome');
    }
    if (heldAmount === null) {
      return 'HOLD_MISMATCH';
    }
    const held = heldAmount instanceof Money ? heldAmount : Money.from(heldAmount);
    if (!held.equals(this._tuition.amount)) {
      return 'HOLD_MISMATCH';
    }

    const transition: SettlementTransition =
      result.outcome === 'ACCEPTED'
        ? { kind: 'CAPTURE', holdStatus: 'CAPTURED', paymentStatus: 'SUCCEEDED', failureCode: null }
        : {
            kind: 'RELEASE',
            holdStatus: 'RELEASED',
            paymentStatus: 'FAILED',
            failureCode: result.code,
          };

    this._status = transition.paymentStatus;
    this._failureCode = transition.failureCode;
    if (this._dispatch) {
      this._dispatch = { ...this._dispatch, terminal: { ...result } };
    }
    return transition;
  }

  public verifyOtp(now: Date, matches: boolean, attemptLimit: number): VerificationDecision {
    if (this._status === 'EXPIRED') {
      return { kind: 'REJECTED', error: 'OTP_EXPIRED', changed: false };
    }
    if (this._failureCode === 'OTP_ATTEMPTS_EXCEEDED') {
      return { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: false };
    }
    if (this._status !== 'PENDING_OTP') {
      return { kind: 'REJECTED', error: 'PAYMENT_ALREADY_FINALIZED', changed: false };
    }
    const challenge = this._challenge;
    if (!challenge) {
      throw new DomainInvariantViolation('Pending payment has no OTP challenge');
    }

    const decision = evaluateOtp({
      now,
      matches,
      attemptLimit,
      expiresAt: challenge.expiresAt,
      failedAttempts: challenge.failedAttempts,
    });

    if (decision === 'VALID') {
      this._challenge = { ...challenge, status: 'CONSUMED' };
      this._status = 'PROCESSING';
      return { kind: 'AUTHORIZED' };
    }
    if (decision === 'EXPIRED') {
      this._challenge = { ...challenge, status: 'EXPIRED' };
      this._status = 'EXPIRED';
      return { kind: 'REJECTED', error: 'OTP_EXPIRED', changed: true };
    }

    const nextAttempts = challenge.failedAttempts + 1;
    if (decision === 'LOCKED') {
      this._challenge = { ...challenge, failedAttempts: nextAttempts, status: 'LOCKED' };
      this._status = 'FAILED';
      this._failureCode = 'OTP_ATTEMPTS_EXCEEDED';
      return { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: true };
    }

    this._challenge = { ...challenge, failedAttempts: nextAttempts, status: 'ACTIVE' };
    return { kind: 'REJECTED', error: 'OTP_INVALID', changed: true };
  }

  public verificationState() {
    return {
      id: this._id,
      status: this._status,
      failureCode: this._failureCode,
      challenge: this._challenge && {
        id: this._challenge.id,
        status: this._challenge.status,
        failedAttempts: this._challenge.failedAttempts,
      },
    };
  }
}
