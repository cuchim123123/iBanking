import {
  DomainInvariantViolation,
  type PayableTuition,
  type PaymentStatus,
} from '../payment.entity';

export type TuitionRevalidationOutcome =
  'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED';

export interface PaymentStateContext {
  readonly obligationId: string;
  readonly obligationVersion: string;
  readonly amountVnd: bigint;
  readonly hasUniversityOutcome: boolean;
  transitionToProcessing(): void;
  transitionToAwaitingUniversity(deadline: Date, envelope: unknown, fingerprint: string): void;
  transitionToProcessingAfterUniversity(evidence: unknown): void;
  transitionToFailed(failureCode: string, completedAt: Date): void;
  transitionToExpired(completedAt: Date): void;
  transitionToSucceeded(evidence: unknown, completedAt: Date): void;
}

export interface PaymentState {
  readonly status: PaymentStatus;
  readonly isTerminal: boolean;
  readonly canReceiveUniversityCallback: boolean;
  markProcessing(ctx: PaymentStateContext): void;
  revalidateTuition(
    ctx: PaymentStateContext,
    current: PayableTuition | null,
  ): TuitionRevalidationOutcome;
  placeHold(ctx: PaymentStateContext, deadline: Date, envelope: unknown, fingerprint: string): void;
  confirmUniversity(ctx: PaymentStateContext, evidence: unknown): void;
  markFailed(ctx: PaymentStateContext, failureCode: string, now: Date): void;
  markExpired(ctx: PaymentStateContext, now: Date): void;
  markSucceeded(ctx: PaymentStateContext, evidence: unknown, now: Date): void;
}

function fail(message: string): never {
  throw new DomainInvariantViolation(message);
}

class PendingOtpPaymentState implements PaymentState {
  readonly status: PaymentStatus = 'PENDING_OTP';
  readonly isTerminal = false;
  readonly canReceiveUniversityCallback = false;

  markProcessing(ctx: PaymentStateContext): void {
    ctx.transitionToProcessing();
  }

  revalidateTuition = (): TuitionRevalidationOutcome =>
    fail('Only a PROCESSING payment can revalidate tuition');

  placeHold = (): void => fail('Only a PROCESSING payment can place a hold');

  confirmUniversity = (): void =>
    fail('Only an AWAITING_UNIVERSITY payment can confirm university outcome');

  markFailed(ctx: PaymentStateContext, failureCode: string, now: Date): void {
    ctx.transitionToFailed(failureCode, now);
  }

  markExpired(ctx: PaymentStateContext, now: Date): void {
    ctx.transitionToExpired(now);
  }

  markSucceeded = (): void => fail(`Cannot succeed payment from current status ${this.status}`);
}

class ProcessingPaymentState implements PaymentState {
  readonly status: PaymentStatus = 'PROCESSING';
  readonly isTerminal = false;
  readonly canReceiveUniversityCallback = true;

  markProcessing = (): void =>
    fail(`Cannot transition to PROCESSING from current status ${this.status}`);

  revalidateTuition(
    ctx: PaymentStateContext,
    current: PayableTuition | null,
  ): TuitionRevalidationOutcome {
    if (ctx.hasUniversityOutcome) {
      return fail('University outcome has already been recorded for this payment');
    }
    if (!current) return 'INVOICE_NOT_FOUND';
    if (current.status === 'PAID') return 'INVOICE_ALREADY_PAID';

    const matches =
      current.obligationId.toLowerCase() === ctx.obligationId.toLowerCase() &&
      BigInt(current.amountVnd) === ctx.amountVnd &&
      current.version === ctx.obligationVersion;

    return matches ? 'ELIGIBLE' : 'OBLIGATION_CHANGED';
  }

  placeHold(
    ctx: PaymentStateContext,
    deadline: Date,
    envelope: unknown,
    fingerprint: string,
  ): void {
    if (ctx.hasUniversityOutcome) {
      fail('University outcome has already been recorded for this payment');
    }
    ctx.transitionToAwaitingUniversity(deadline, envelope, fingerprint);
  }

  confirmUniversity(ctx: PaymentStateContext): void {
    if (!ctx.hasUniversityOutcome) {
      fail('Only an AWAITING_UNIVERSITY payment can confirm university outcome');
    }
  }

  markFailed(ctx: PaymentStateContext, failureCode: string, now: Date): void {
    ctx.transitionToFailed(failureCode, now);
  }

  markExpired = (): void => fail('Only a PENDING_OTP payment can expire');

  markSucceeded(ctx: PaymentStateContext, evidence: unknown, now: Date): void {
    ctx.transitionToSucceeded(evidence, now);
  }
}

class AwaitingUniversityPaymentState implements PaymentState {
  readonly status: PaymentStatus = 'AWAITING_UNIVERSITY';
  readonly isTerminal = false;
  readonly canReceiveUniversityCallback = true;

  markProcessing = (): void =>
    fail(`Cannot transition to PROCESSING from current status ${this.status}`);

  revalidateTuition = (): TuitionRevalidationOutcome =>
    fail('Only a PROCESSING payment can revalidate tuition');

  placeHold = (): void => fail('Only a PROCESSING payment can place a hold');

  confirmUniversity(ctx: PaymentStateContext, evidence: unknown): void {
    ctx.transitionToProcessingAfterUniversity(evidence);
  }

  markFailed(ctx: PaymentStateContext, failureCode: string, now: Date): void {
    ctx.transitionToFailed(failureCode, now);
  }

  markExpired = (): void => fail('Only a PENDING_OTP payment can expire');

  markSucceeded(ctx: PaymentStateContext, evidence: unknown, now: Date): void {
    ctx.transitionToSucceeded(evidence, now);
  }
}

class TerminalPaymentState implements PaymentState {
  readonly isTerminal = true;

  constructor(
    readonly status: Extract<PaymentStatus, 'SUCCEEDED' | 'FAILED' | 'EXPIRED'>,
    readonly canReceiveUniversityCallback: boolean,
  ) {}

  markProcessing = (): void =>
    fail(`Cannot transition to PROCESSING from current status ${this.status}`);

  revalidateTuition = (): TuitionRevalidationOutcome =>
    fail('Only a PROCESSING payment can revalidate tuition');

  placeHold = (): void => fail('Only a PROCESSING payment can place a hold');

  confirmUniversity = (): void =>
    fail(`Cannot confirm university outcome on terminal ${this.status} payment`);

  markFailed = (): void => fail(`Cannot fail an already ${this.status} payment`);

  markExpired = (): void => fail('Only a PENDING_OTP payment can expire');

  markSucceeded = (): void => fail(`Cannot succeed payment from current status ${this.status}`);
}

const PAYMENT_STATES: Record<PaymentStatus, PaymentState> = {
  PENDING_OTP: new PendingOtpPaymentState(),
  PROCESSING: new ProcessingPaymentState(),
  AWAITING_UNIVERSITY: new AwaitingUniversityPaymentState(),
  SUCCEEDED: new TerminalPaymentState('SUCCEEDED', true),
  FAILED: new TerminalPaymentState('FAILED', true),
  EXPIRED: new TerminalPaymentState('EXPIRED', false),
};

export function resolvePaymentState(status: PaymentStatus): PaymentState {
  return PAYMENT_STATES[status];
}
