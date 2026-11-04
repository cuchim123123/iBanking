import { evaluateOtp } from './otp';

export type PaymentStatus = 'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export type AuthorizedTuition = { obligationId: string; amountVnd: string; version: string };
export type PayableTuition = AuthorizedTuition & { status: 'OPEN' | 'PAID' };
type UniversityEvidence = {
  bankId: string; paymentId: string; requestFingerprint: string; recordedAt: string;
} & ({ outcome: 'ACCEPTED'; settlementId: string } | { outcome: 'REJECTED' | 'CLOSED'; code: string });
export type SettlementConflict = 'IDENTITY_MISMATCH' | 'PAYMENT_MISSING' | 'DISPATCH_NOT_PERMITTED'
  | 'FINGERPRINT_MISMATCH' | 'TERMINAL_MISMATCH' | 'EVENT_ID_CONFLICT' | 'HOLD_MISMATCH' | 'HOLD_NOT_COVERED';
export type SettlementTransition =
  | { kind: 'CAPTURE'; holdStatus: 'CAPTURED'; paymentStatus: 'SUCCEEDED'; failureCode: null }
  | { kind: 'RELEASE'; holdStatus: 'RELEASED'; paymentStatus: 'FAILED'; failureCode: string };

type Challenge = {
  id: string;
  expiresAt: Date;
  failedAttempts: number;
  status: 'ACTIVE' | 'EXPIRED' | 'LOCKED' | 'CONSUMED';
};

type PaymentState = {
  id: string;
  status: PaymentStatus;
  failureCode: string | null;
  challenge: Challenge | null;
  tuition: AuthorizedTuition;
  dispatch?: { permitted: boolean; fingerprint: string | null; terminal: UniversityEvidence | null };
};

type VerificationDecision =
  | { kind: 'AUTHORIZED' }
  | { kind: 'REJECTED'; error: 'OTP_EXPIRED' | 'OTP_ATTEMPTS_EXCEEDED' | 'OTP_INVALID' | 'PAYMENT_ALREADY_FINALIZED'; changed: boolean };

export class Payment {
  private constructor(private readonly state: PaymentState) {}

  static reconstitute(state: PaymentState): Payment {
    const challenge = state.challenge && { ...state.challenge, expiresAt: new Date(state.challenge.expiresAt) };
    const dispatch = state.dispatch && { ...state.dispatch, terminal: state.dispatch.terminal && { ...state.dispatch.terminal } };
    return new Payment({ ...state, challenge, dispatch, tuition: { ...state.tuition } });
  }

  static start(id: string, tuition: AuthorizedTuition): Payment {
    return Payment.reconstitute({ id, tuition, status: 'PENDING_OTP', failureCode: null, challenge: null });
  }

  get obligationId(): string {
    return this.state.tuition.obligationId;
  }

  get status(): PaymentStatus {
    return this.state.status;
  }

  revalidateTuition(current: PayableTuition | null):
    'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED' {
    if (this.state.status !== 'PROCESSING') throw new Error('Only an authorized payment can revalidate tuition');
    if (!current) return 'INVOICE_NOT_FOUND';
    if (current.status === 'PAID') return 'INVOICE_ALREADY_PAID';
    const { obligationId, amountVnd, version } = this.state.tuition;
    return current.obligationId === obligationId && current.amountVnd === amountVnd && current.version === version
      ? 'ELIGIBLE' : 'OBLIGATION_CHANGED';
  }

  holdRequest(): AuthorizedTuition | null {
    return this.state.status === 'PROCESSING' ? { ...this.state.tuition } : null;
  }

  placeHold(deadline: Date) {
    const tuition = this.holdRequest();
    if (!tuition) throw new Error('Only an authorized payment can place a hold');
    this.state.status = 'AWAITING_UNIVERSITY';
    return { obligationId: tuition.obligationId, expectedVersion: tuition.version, amountVnd: tuition.amountVnd,
      currency: 'VND' as const, acceptUntil: deadline.toISOString() };
  }

  declineHold(reason: 'GUARD_OCCUPIED' | 'BALANCE_UNAVAILABLE'): 'OBLIGATION_IN_PROGRESS' | 'INSUFFICIENT_FUNDS' {
    if (!this.holdRequest()) throw new Error('Only an authorized payment can decline a hold');
    const code = reason === 'GUARD_OCCUPIED' ? 'OBLIGATION_IN_PROGRESS' : 'INSUFFICIENT_FUNDS';
    this.state.status = 'FAILED';
    this.state.failureCode = code;
    return code;
  }

  assessUniversityOutcome(result: UniversityEvidence): 'REPLAY' | 'PENDING'
    | 'IDENTITY_MISMATCH' | 'DISPATCH_NOT_PERMITTED' | 'FINGERPRINT_MISMATCH' | 'TERMINAL_MISMATCH' {
    if (result.paymentId.toLowerCase() !== this.state.id.toLowerCase()) return 'IDENTITY_MISMATCH';
    const dispatch = this.state.dispatch;
    if (!dispatch?.permitted) return 'DISPATCH_NOT_PERMITTED';
    if (result.requestFingerprint !== dispatch.fingerprint) return 'FINGERPRINT_MISMATCH';
    if (this.state.status === 'AWAITING_UNIVERSITY') return 'PENDING';
    const previous = dispatch.terminal;
    if (!previous || previous.outcome !== result.outcome || previous.recordedAt !== result.recordedAt ||
        previous.paymentId !== result.paymentId || previous.bankId !== result.bankId ||
        previous.requestFingerprint !== result.requestFingerprint) return 'TERMINAL_MISMATCH';
    const matches = previous.outcome === 'ACCEPTED' && result.outcome === 'ACCEPTED'
      ? previous.settlementId === result.settlementId
      : previous.outcome !== 'ACCEPTED' && result.outcome !== 'ACCEPTED' && previous.code === result.code;
    return matches ? 'REPLAY' : 'TERMINAL_MISMATCH';
  }

  settle(result: UniversityEvidence, heldAmount: string | null): SettlementTransition | 'HOLD_MISMATCH' {
    if (this.assessUniversityOutcome(result) !== 'PENDING') throw new Error('Payment cannot settle this outcome');
    if (heldAmount !== this.state.tuition.amountVnd) return 'HOLD_MISMATCH';
    const transition: SettlementTransition = result.outcome === 'ACCEPTED'
      ? { kind: 'CAPTURE', holdStatus: 'CAPTURED', paymentStatus: 'SUCCEEDED', failureCode: null }
      : { kind: 'RELEASE', holdStatus: 'RELEASED', paymentStatus: 'FAILED', failureCode: result.code };
    this.state.status = transition.paymentStatus;
    this.state.failureCode = transition.failureCode;
    if (this.state.dispatch) this.state.dispatch.terminal = { ...result };
    return transition;
  }

  verifyOtp(now: Date, matches: boolean, attemptLimit: number): VerificationDecision {
    const state = this.state;
    if (state.status === 'EXPIRED') return { kind: 'REJECTED', error: 'OTP_EXPIRED', changed: false };
    if (state.failureCode === 'OTP_ATTEMPTS_EXCEEDED') {
      return { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: false };
    }
    if (state.status !== 'PENDING_OTP') return { kind: 'REJECTED', error: 'PAYMENT_ALREADY_FINALIZED', changed: false };
    const challenge = state.challenge;
    if (!challenge) throw new Error('Pending payment has no OTP challenge');

    const decision = evaluateOtp({ now, matches, attemptLimit,
      expiresAt: challenge.expiresAt, failedAttempts: challenge.failedAttempts });
    if (decision === 'VALID') {
      challenge.status = 'CONSUMED';
      state.status = 'PROCESSING';
      return { kind: 'AUTHORIZED' };
    }
    if (decision === 'EXPIRED') {
      challenge.status = 'EXPIRED';
      state.status = 'EXPIRED';
      return { kind: 'REJECTED', error: 'OTP_EXPIRED', changed: true };
    }

    challenge.failedAttempts++;
    if (decision === 'LOCKED') {
      challenge.status = 'LOCKED';
      state.status = 'FAILED';
      state.failureCode = 'OTP_ATTEMPTS_EXCEEDED';
      return { kind: 'REJECTED', error: 'OTP_ATTEMPTS_EXCEEDED', changed: true };
    }
    challenge.status = 'ACTIVE';
    return { kind: 'REJECTED', error: 'OTP_INVALID', changed: true };
  }

  verificationState() {
    const { id, status, failureCode, challenge } = this.state;
    return { id, status, failureCode, challenge: challenge && {
      id: challenge.id, status: challenge.status, failedAttempts: challenge.failedAttempts,
    } };
  }
}
