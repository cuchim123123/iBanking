import { evaluateOtp } from './otp';

export type PaymentStatus = 'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export type AuthorizedTuition = { obligationId: string; amountVnd: string; version: string };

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
};

type VerificationDecision =
  | { kind: 'AUTHORIZED' }
  | { kind: 'REJECTED'; error: 'OTP_EXPIRED' | 'OTP_ATTEMPTS_EXCEEDED' | 'OTP_INVALID' | 'PAYMENT_ALREADY_FINALIZED'; changed: boolean };

export class Payment {
  private constructor(private readonly state: PaymentState) {}

  static reconstitute(state: PaymentState): Payment {
    const challenge = state.challenge && { ...state.challenge, expiresAt: new Date(state.challenge.expiresAt) };
    return new Payment({ ...state, challenge, tuition: { ...state.tuition } });
  }

  get obligationId(): string {
    return this.state.tuition.obligationId;
  }

  revalidateTuition(current: (AuthorizedTuition & { status: 'OPEN' | 'PAID' }) | null):
    'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED' {
    if (this.state.status !== 'PROCESSING') throw new Error('Only an authorized payment can revalidate tuition');
    if (!current) return 'INVOICE_NOT_FOUND';
    if (current.status === 'PAID') return 'INVOICE_ALREADY_PAID';
    const { obligationId, amountVnd, version } = this.state.tuition;
    return current.obligationId === obligationId && current.amountVnd === amountVnd && current.version === version
      ? 'ELIGIBLE' : 'OBLIGATION_CHANGED';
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
