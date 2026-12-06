import { DomainInvariantViolation } from '../errors/domain-error';
import { TuitionFee } from '../value-objects/tuition-fee.vo';
import type { TuitionObligation } from './tuition-obligation.entity';

export interface ConfirmationRequest {
  readonly obligationId: string;
  readonly expectedVersion: string;
  readonly amountVnd: string;
  readonly currency: 'VND';
  readonly acceptUntil: string;
}

export type TerminalDecision =
  | { readonly outcome: 'ACCEPTED'; readonly settlementId: string }
  | {
      readonly outcome: 'REJECTED';
      readonly code: 'ALREADY_PAID' | 'OBLIGATION_CHANGED' | 'OBLIGATION_NOT_FOUND' | 'INELIGIBLE';
    }
  | { readonly outcome: 'CLOSED'; readonly code: 'ACCEPTANCE_WINDOW_ELAPSED' };

export type ConfirmationEvidence = TerminalDecision & {
  readonly bankId: string;
  readonly paymentId: string;
  readonly requestFingerprint: string;
  readonly recordedAt: string;
};

export type ConfirmationStatus =
  | ConfirmationEvidence
  | {
      readonly outcome: 'QUEUED';
      readonly bankId: string;
      readonly paymentId: string;
      readonly requestFingerprint: string;
      readonly acceptUntil: string;
    };

export interface ConfirmationOperationProps {
  readonly bankId: string;
  readonly paymentId: string;
  readonly fingerprint: string;
  readonly acceptUntil: Date | string;
  readonly requestEnvelope: ConfirmationRequest;
  readonly result?: TerminalDecision | null;
}

export type DecisionOutcome =
  | { readonly kind: 'ALREADY_TERMINAL'; readonly result: TerminalDecision }
  | { readonly kind: 'DECIDED'; readonly result: TerminalDecision };

export type AdmissionPolicyOutcome =
  | { readonly kind: 'ADMITTED'; readonly operation: ConfirmationOperation }
  | { readonly kind: 'REJECTED'; readonly error: 'TOO_EARLY' | 'INVALID_WINDOW' };

export type SubmissionAssessment =
  | { readonly kind: 'IDEMPOTENCY_CONFLICT' }
  | { readonly kind: 'TERMINAL'; readonly result: TerminalDecision }
  | { readonly kind: 'WINDOW_ELAPSED' }
  | { readonly kind: 'TOO_EARLY' }
  | { readonly kind: 'QUEUED' };

const closedDecision = {
  outcome: 'CLOSED',
  code: 'ACCEPTANCE_WINDOW_ELAPSED',
} as const satisfies TerminalDecision;

function timestamp(value: Date): number {
  const time = value.getTime();
  if (!Number.isFinite(time)) throw new DomainInvariantViolation('Invalid confirmation timestamp');
  return time;
}

/** Owns admission, immutable request terms, and the single terminal confirmation decision. */
export class ConfirmationOperation {
  public readonly bankId: string;
  public readonly paymentId: string;
  public readonly fingerprint: string;
  private readonly deadline: number;
  private readonly request: ConfirmationRequest;
  private readonly fee: TuitionFee;
  private decision: TerminalDecision | null;

  private constructor(props: ConfirmationOperationProps) {
    if (!props.bankId.trim() || !props.paymentId.trim() || !props.fingerprint.trim()) {
      throw new DomainInvariantViolation('Confirmation identity must not be empty');
    }
    const request = props.requestEnvelope;
    if (
      !request.obligationId.trim() ||
      !request.expectedVersion.trim() ||
      request.currency !== 'VND'
    ) {
      throw new DomainInvariantViolation('Invalid confirmation obligation terms');
    }
    this.deadline = timestamp(new Date(props.acceptUntil));
    if (timestamp(new Date(request.acceptUntil)) !== this.deadline) {
      throw new DomainInvariantViolation('Confirmation deadline does not match its request');
    }
    this.bankId = props.bankId;
    this.paymentId = props.paymentId;
    this.fingerprint = props.fingerprint;
    this.request = { ...request };
    this.fee = TuitionFee.from(request.amountVnd);
    this.decision = props.result ? { ...props.result } : null;
  }

  public static reconstitute(props: ConfirmationOperationProps): ConfirmationOperation {
    return new ConfirmationOperation(props);
  }

  public static start(props: Omit<ConfirmationOperationProps, 'result'>): ConfirmationOperation {
    return new ConfirmationOperation({ ...props, result: null });
  }

  public static admit(
    props: Omit<ConfirmationOperationProps, 'acceptUntil' | 'result'> & {
      now: Date;
      maxWindowSeconds: number;
      close: boolean;
    },
  ): AdmissionPolicyOutcome {
    const acceptUntil = new Date(props.requestEnvelope.acceptUntil);
    const remainingMs = timestamp(acceptUntil) - timestamp(props.now);
    if (props.close && remainingMs > 0) {
      return { kind: 'REJECTED', error: 'TOO_EARLY' };
    }
    if (remainingMs > props.maxWindowSeconds * 1000) {
      return { kind: 'REJECTED', error: 'INVALID_WINDOW' };
    }
    return { kind: 'ADMITTED', operation: ConfirmationOperation.start({ ...props, acceptUntil }) };
  }

  get obligationId(): string {
    return this.request.obligationId;
  }

  get acceptUntil(): Date {
    return new Date(this.deadline);
  }

  get requestEnvelope(): ConfirmationRequest {
    return { ...this.request };
  }

  get result(): TerminalDecision | null {
    return this.decision ? { ...this.decision } : null;
  }

  get isTerminal(): boolean {
    return this.decision !== null;
  }

  public assessSubmission(fingerprint: string, now: Date, close: boolean): SubmissionAssessment {
    if (this.fingerprint !== fingerprint) return { kind: 'IDEMPOTENCY_CONFLICT' };
    if (this.decision) return { kind: 'TERMINAL', result: { ...this.decision } };
    if (timestamp(now) >= this.deadline) return { kind: 'WINDOW_ELAPSED' };
    return close ? { kind: 'TOO_EARLY' } : { kind: 'QUEUED' };
  }

  public closeElapsed(now: Date): TerminalDecision {
    if (this.decision) return { ...this.decision };
    if (timestamp(now) < this.deadline) {
      throw new DomainInvariantViolation(
        'Cannot close confirmation before acceptance window elapses',
      );
    }
    this.decision = closedDecision;
    return { ...this.decision };
  }

  /** Evaluates the uniquely identified, locked obligation against the pinned request. */
  public decide(
    obligation: TuitionObligation | null,
    now: Date,
    settlementIdGenerator: () => string,
  ): DecisionOutcome {
    if (this.decision) return { kind: 'ALREADY_TERMINAL', result: { ...this.decision } };
    if (timestamp(now) >= this.deadline) return { kind: 'DECIDED', result: this.closeElapsed(now) };

    const decision = this.evaluateObligation(obligation, settlementIdGenerator);
    this.decision = decision;
    return { kind: 'DECIDED', result: { ...decision } };
  }

  private evaluateObligation(
    obligation: TuitionObligation | null,
    settlementIdGenerator: () => string,
  ): TerminalDecision {
    if (!obligation) return { outcome: 'REJECTED', code: 'OBLIGATION_NOT_FOUND' };
    if (obligation.id !== this.obligationId)
      return { outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' };
    if (!obligation.isPayable()) return { outcome: 'REJECTED', code: 'ALREADY_PAID' };
    if (!obligation.matches(this.request.expectedVersion, this.fee)) {
      return { outcome: 'REJECTED', code: 'OBLIGATION_CHANGED' };
    }
    const settlementId = settlementIdGenerator();
    if (!settlementId.trim()) throw new DomainInvariantViolation('Settlement ID must not be empty');
    return { outcome: 'ACCEPTED', settlementId };
  }
}
