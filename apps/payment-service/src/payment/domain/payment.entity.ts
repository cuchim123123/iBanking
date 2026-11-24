import {
  resolvePaymentState,
  type PaymentState,
  type PaymentStateContext,
  type TuitionRevalidationOutcome,
} from './states/payment-state';
import { Money } from './value-objects/money.vo';

export type PaymentStatus =
  'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';

export class DomainInvariantViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainInvariantViolation';
    Object.setPrototypeOf(this, DomainInvariantViolation.prototype);
  }
}

export class OptimisticConcurrencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptimisticConcurrencyError';
    Object.setPrototypeOf(this, OptimisticConcurrencyError.prototype);
  }
}

export interface UniversityEvidence {
  paymentId: string;
  bankId: string;
  outcome: 'ACCEPTED' | 'REJECTED' | 'CLOSED' | 'QUEUED';
  code: string | null;
  settlementId?: string;
  recordedAt: string;
  requestFingerprint?: string;
}

export interface PayableTuition {
  obligationId: string;
  studentId?: string;
  amountVnd: bigint | string;
  version: string;
  status: 'OPEN' | 'PAID';
}

export class Payment {
  private _persistedVersion: number;
  private _state: PaymentState;
  private readonly _money: Money;

  private constructor(
    private readonly _id: string,
    private readonly _payerId: string,
    private readonly _accountId: string,
    private readonly _obligationId: string,
    private readonly _obligationVersion: string,
    private readonly _studentId: string | null,
    private readonly _amountVnd: bigint,
    private readonly _termsVersion: string,
    private readonly _recipientEmail: string,
    private _status: PaymentStatus,
    private _failureCode: string | null,
    private _version: number,
    private _acceptUntil: Date | null,
    private _requestEnvelope: unknown,
    private _requestFingerprint: string | null,
    private _outcomeEvidence: unknown,
    private readonly _createdAt: Date = new Date(),
    private _completedAt: Date | null = null,
    private _otpExpiresAt: Date | null = null,
  ) {
    this._money = Money.positive(_amountVnd);
    this._state = resolvePaymentState(_status);
    this._persistedVersion = _version;
  }

  static create(input: {
    id: string;
    payerId: string;
    accountId: string;
    obligationId: string;
    obligationVersion: string;
    studentId?: string | null;
    amountVnd: bigint;
    termsVersion: string;
    recipientEmail: string;
    otpExpiresAt?: Date | null;
  }): Payment {
    return new Payment(
      input.id.toLowerCase(),
      input.payerId.toLowerCase(),
      input.accountId.toLowerCase(),
      input.obligationId.toLowerCase(),
      input.obligationVersion,
      input.studentId ?? null,
      input.amountVnd,
      input.termsVersion,
      input.recipientEmail,
      'PENDING_OTP',
      null,
      1,
      null,
      null,
      null,
      null,
      new Date(),
      null,
      input.otpExpiresAt ?? null,
    );
  }

  static reconstitute(input: {
    id: string;
    payerId: string;
    accountId: string;
    obligationId: string;
    obligationVersion: string;
    studentId?: string | null;
    amountVnd: bigint | string;
    termsVersion: string;
    recipientEmail: string;
    status: PaymentStatus;
    failureCode: string | null;
    version: number;
    acceptUntil?: Date | null;
    requestEnvelope?: unknown;
    requestFingerprint?: string | null;
    outcomeEvidence?: unknown;
    createdAt?: Date;
    completedAt?: Date | null;
    otpExpiresAt?: Date | null;
  }): Payment {
    return new Payment(
      input.id.toLowerCase(),
      input.payerId.toLowerCase(),
      input.accountId.toLowerCase(),
      input.obligationId.toLowerCase(),
      input.obligationVersion,
      input.studentId ?? null,
      BigInt(input.amountVnd),
      input.termsVersion,
      input.recipientEmail,
      input.status,
      input.failureCode,
      input.version,
      input.acceptUntil ?? null,
      input.requestEnvelope ?? null,
      input.requestFingerprint ?? null,
      input.outcomeEvidence ?? null,
      input.createdAt ?? new Date(),
      input.completedAt ?? null,
      input.otpExpiresAt ?? null,
    );
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get completedAt(): Date | null {
    return this._completedAt;
  }

  get otpExpiresAt(): Date | null {
    return this._otpExpiresAt;
  }

  get id(): string {
    return this._id;
  }

  get payerId(): string {
    return this._payerId;
  }

  get accountId(): string {
    return this._accountId;
  }

  get obligationId(): string {
    return this._obligationId;
  }

  get obligationVersion(): string {
    return this._obligationVersion;
  }

  get studentId(): string | null {
    return this._studentId;
  }

  get amountVnd(): bigint {
    return this._amountVnd;
  }

  get termsVersion(): string {
    return this._termsVersion;
  }

  get recipientEmail(): string {
    return this._recipientEmail;
  }

  get status(): PaymentStatus {
    return this._status;
  }

  get failureCode(): string | null {
    return this._failureCode;
  }

  get version(): number {
    return this._version;
  }

  get persistedVersion(): number {
    return this._persistedVersion;
  }

  commitVersion(): void {
    this._persistedVersion = this._version;
  }

  get acceptUntil(): Date | null {
    return this._acceptUntil;
  }

  get requestEnvelope(): unknown {
    return this._requestEnvelope;
  }

  get requestFingerprint(): string | null {
    return this._requestFingerprint;
  }

  get money(): Money {
    return this._money;
  }

  get outcomeEvidence(): unknown {
    return this._outcomeEvidence;
  }

  isTerminal(): boolean {
    return this._state.isTerminal;
  }

  canReceiveUniversityCallback(): boolean {
    return this._state.canReceiveUniversityCallback;
  }

  matchesRequestFingerprint(fingerprint?: string | null): boolean {
    if (!this._requestFingerprint) return true;
    return this._requestFingerprint === fingerprint;
  }

  isAcceptWindowExpired(now: Date = new Date()): boolean {
    return Boolean(this._acceptUntil && now.getTime() >= this._acceptUntil.getTime());
  }

  isOtpWindowExpired(now: Date = new Date()): boolean {
    return Boolean(this._otpExpiresAt && now.getTime() >= this._otpExpiresAt.getTime());
  }

  updateOtpWindow(expiresAt: Date): void {
    if (this._status !== 'PENDING_OTP') {
      throw new DomainInvariantViolation(
        `Cannot reissue OTP window when payment status is ${this._status}`,
      );
    }
    this._otpExpiresAt = expiresAt;
    this._version += 1;
  }

  private get stateContext(): PaymentStateContext {
    return {
      obligationId: this._obligationId,
      obligationVersion: this._obligationVersion,
      amountVnd: this._amountVnd,
      hasUniversityOutcome: this._outcomeEvidence !== null && this._outcomeEvidence !== undefined,
      transitionToProcessing: () => {
        this._status = 'PROCESSING';
        this._state = resolvePaymentState('PROCESSING');
        this._version += 1;
      },
      transitionToAwaitingUniversity: (deadline, envelope, fingerprint) => {
        this._status = 'AWAITING_UNIVERSITY';
        this._state = resolvePaymentState('AWAITING_UNIVERSITY');
        this._acceptUntil = deadline;
        this._requestEnvelope = envelope;
        this._requestFingerprint = fingerprint;
        this._version += 1;
      },
      transitionToProcessingAfterUniversity: (evidence) => {
        this._status = 'PROCESSING';
        this._state = resolvePaymentState('PROCESSING');
        this._outcomeEvidence = evidence;
        this._version += 1;
      },
      transitionToFailed: (failureCode, completedAt) => {
        this._status = 'FAILED';
        this._state = resolvePaymentState('FAILED');
        this._failureCode = failureCode;
        this._completedAt = completedAt;
        this._version += 1;
      },
      transitionToExpired: (completedAt) => {
        this._status = 'EXPIRED';
        this._state = resolvePaymentState('EXPIRED');
        this._completedAt = completedAt;
        this._version += 1;
      },
      transitionToSucceeded: (evidence, completedAt) => {
        this._status = 'SUCCEEDED';
        this._state = resolvePaymentState('SUCCEEDED');
        this._outcomeEvidence = evidence;
        this._completedAt = completedAt;
        this._version += 1;
      },
    };
  }

  markProcessing(): void {
    this._state.markProcessing(this.stateContext);
  }

  revalidateTuition(current: PayableTuition | null): TuitionRevalidationOutcome {
    return this._state.revalidateTuition(this.stateContext, current);
  }

  placeHold(deadline: Date, envelope: unknown, fingerprint: string): void {
    this._state.placeHold(this.stateContext, deadline, envelope, fingerprint);
  }

  confirmUniversity(evidence: unknown): void {
    this._state.confirmUniversity(this.stateContext, evidence);
  }

  markFailed(failureCode: string, now: Date = new Date()): void {
    this._state.markFailed(this.stateContext, failureCode, now);
  }

  markExpired(now: Date = new Date()): void {
    this._state.markExpired(this.stateContext, now);
  }

  markSucceeded(evidence: unknown, now: Date = new Date()): void {
    this._state.markSucceeded(this.stateContext, evidence, now);
  }
}
