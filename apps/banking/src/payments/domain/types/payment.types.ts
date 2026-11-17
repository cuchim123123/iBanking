import { Money } from '../value-objects/money.vo';

export type PaymentStatus =
  'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export interface AuthorizedTuition {
  readonly obligationId: string;
  readonly studentId?: string;
  readonly amount: Money;
  readonly amountVnd: string;
  readonly version: string;
}

export type PayableTuition = {
  readonly studentId?: string;
  readonly obligationId: string;
  readonly version: string;
  readonly status: 'OPEN' | 'PAID';
  readonly amountVnd?: string;
  readonly amount?: Money;
};

export type UniversityEvidence = {
  readonly bankId: string;
  readonly paymentId: string;
  readonly requestFingerprint: string;
  readonly recordedAt: string;
} & (
  | { readonly outcome: 'ACCEPTED'; readonly settlementId: string }
  | { readonly outcome: 'REJECTED' | 'CLOSED'; readonly code: string }
);

export type SettlementConflict =
  | 'IDENTITY_MISMATCH'
  | 'PAYMENT_MISSING'
  | 'DISPATCH_NOT_PERMITTED'
  | 'FINGERPRINT_MISMATCH'
  | 'TERMINAL_MISMATCH'
  | 'EVENT_ID_CONFLICT'
  | 'HOLD_MISMATCH'
  | 'HOLD_NOT_COVERED';

export type SettlementTransition =
  | {
      readonly kind: 'CAPTURE';
      readonly holdStatus: 'CAPTURED';
      readonly paymentStatus: 'SUCCEEDED';
      readonly failureCode: null;
    }
  | {
      readonly kind: 'RELEASE';
      readonly holdStatus: 'RELEASED';
      readonly paymentStatus: 'FAILED';
      readonly failureCode: string;
    };

export interface ChallengeProps {
  readonly id: string;
  readonly expiresAt: Date;
  readonly failedAttempts: number;
  readonly status: 'ACTIVE' | 'EXPIRED' | 'LOCKED' | 'CONSUMED';
}

export interface DispatchProps {
  readonly permitted: boolean;
  readonly fingerprint: string | null;
  readonly terminal: UniversityEvidence | null;
}

export interface PaymentProps {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly failureCode: string | null;
  readonly tuition: {
    readonly obligationId: string;
    readonly studentId?: string;
    readonly amountVnd: string;
    readonly version: string;
  };
  readonly challenge?: ChallengeProps | null;
  readonly dispatch?: DispatchProps | null;
}

export type VerificationDecision =
  | { readonly kind: 'AUTHORIZED' }
  | {
      readonly kind: 'REJECTED';
      readonly error:
        'OTP_EXPIRED' | 'OTP_ATTEMPTS_EXCEEDED' | 'OTP_INVALID' | 'PAYMENT_ALREADY_FINALIZED';
      readonly changed: boolean;
    };
