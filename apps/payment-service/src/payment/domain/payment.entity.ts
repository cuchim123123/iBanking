import {
  confirmsLedgerCapture,
  confirmsReservationState,
  type ParticipantEvidence,
} from './participant-evidence';
import {
  sameUniversityEvidence,
  type UniversityEvidence,
  type UniversityRequest,
} from './university-evidence';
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

export interface PayableTuition {
  obligationId: string;
  studentId?: string;
  amountVnd: bigint | string;
  version: string;
  status: 'OPEN' | 'PAID';
}

export type OtpEvidence = 'VERIFIED' | 'LOCKED' | 'EXPIRED' | 'MISSING';
export type OtpDecision =
  | 'ACTIVATED'
  | 'ALREADY_ACTIVATED'
  | 'ALREADY_LOCKED'
  | 'FINALIZED'
  | 'WRONG_PAYER'
  | 'REISSUE'
  | 'OTP_EXPIRED'
  | 'OTP_ATTEMPTS_EXCEEDED';

export class Payment {
  static verifyTuitionSelection(
    tuition: PayableTuition,
    obligationId: string,
    studentId: string,
  ): 'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' {
    if (
      tuition.obligationId.toLowerCase() !== obligationId.toLowerCase() ||
      tuition.studentId?.trim().toUpperCase() !== studentId
    )
      return 'INVOICE_NOT_FOUND';
    return tuition.status === 'OPEN' ? 'ELIGIBLE' : 'INVOICE_ALREADY_PAID';
  }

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
    private readonly _createdAt: Date,
    private _completedAt: Date | null = null,
    private _otpExpiresAt: Date | null = null,
    private _otpGeneration: number | null = null,
    private readonly _beneficiaryName: string | null = null,
  ) {
    this._money = Money.positive(_amountVnd);
    this._state = resolvePaymentState(_status);
    this._persistedVersion = _version;
  }

  static create(input: {
    createdAt: Date;
    id: string;
    payerId: string;
    accountId: string;
    obligationId: string;
    obligationVersion: string;
    studentId?: string | null;
    beneficiaryName?: string | null;
    amountVnd: bigint;
    termsVersion: string;
    recipientEmail: string;
    otpExpiresAt?: Date | null;
    otpGeneration?: number | null;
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
      new Date(input.createdAt),
      null,
      input.otpExpiresAt ?? null,
      input.otpGeneration ?? null,
      input.beneficiaryName ?? null,
    );
  }

  static reconstitute(input: {
    id: string;
    payerId: string;
    accountId: string;
    obligationId: string;
    obligationVersion: string;
    studentId?: string | null;
    beneficiaryName?: string | null;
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
    createdAt: Date;
    completedAt?: Date | null;
    otpExpiresAt?: Date | null;
    otpGeneration?: number | null;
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
      new Date(input.createdAt),
      input.completedAt ?? null,
      input.otpExpiresAt ?? null,
      input.otpGeneration ?? null,
      input.beneficiaryName ?? null,
    );
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get beneficiaryName(): string | null {
    return this._beneficiaryName;
  }

  get completedAt(): Date | null {
    return this._completedAt;
  }

  get otpExpiresAt(): Date | null {
    return this._otpExpiresAt;
  }

  get otpGeneration(): number | null {
    return this._otpGeneration;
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

  universityRequest(): UniversityRequest | null {
    if (
      this._status !== 'AWAITING_UNIVERSITY' ||
      !this._requestFingerprint ||
      !this._acceptUntil ||
      !this._requestEnvelope ||
      typeof this._requestEnvelope !== 'object'
    )
      return null;
    const envelope = { ...this._requestEnvelope } as Record<string, unknown>;
    if (
      envelope.obligationId !== this.obligationId ||
      envelope.expectedVersion !== this.obligationVersion ||
      envelope.amountVnd !== this.amountVnd.toString() ||
      envelope.currency !== 'VND' ||
      envelope.acceptUntil !== this._acceptUntil.toISOString()
    )
      return null;
    return {
      paymentId: this.id,
      body: {
        obligationId: this.obligationId,
        expectedVersion: this.obligationVersion,
        amountVnd: this.amountVnd.toString(),
        currency: 'VND',
        acceptUntil: this._acceptUntil.toISOString(),
      },
    };
  }

  recordUniversityEvidence(
    evidence: UniversityEvidence,
    expectedBankId: string,
    canDecide: boolean,
  ): 'APPLIED' | 'REPLAY' | 'CONFLICT' {
    if (
      evidence.bankId !== expectedBankId ||
      evidence.paymentId.toLowerCase() !== this.id.toLowerCase() ||
      !this._requestFingerprint ||
      evidence.requestFingerprint !== this._requestFingerprint
    )
      return 'CONFLICT';

    if (this._outcomeEvidence) {
      return sameUniversityEvidence(this._outcomeEvidence, evidence) ? 'REPLAY' : 'CONFLICT';
    }

    if (!canDecide || !this.universityRequest() || !this._acceptUntil) return 'CONFLICT';
    const recordedAt = Date.parse(evidence.recordedAt);
    const cutoff = this._acceptUntil.getTime();
    if (
      !Number.isFinite(recordedAt) ||
      (evidence.outcome === 'CLOSED' ? recordedAt < cutoff : recordedAt >= cutoff)
    )
      return 'CONFLICT';

    this._outcomeEvidence = { ...evidence };
    if (evidence.outcome === 'ACCEPTED') {
      this._status = 'PROCESSING';
      this._state = resolvePaymentState('PROCESSING');
    }
    this._version += 1;
    return 'APPLIED';
  }

  hasBoundUniversityAcceptance(bankId: string): boolean {
    const evidence = this.boundUniversityOutcome(bankId);
    return (
      this._status === 'PROCESSING' &&
      evidence?.outcome === 'ACCEPTED' &&
      typeof evidence.settlementId === 'string' &&
      evidence.settlementId.length > 0
    );
  }

  authorizedUniversityReleaseReason(bankId: string): string | null {
    const evidence = this.boundUniversityOutcome(bankId);
    if (
      this._status !== 'AWAITING_UNIVERSITY' ||
      !evidence ||
      (evidence.outcome !== 'REJECTED' && evidence.outcome !== 'CLOSED')
    )
      return null;
    return typeof evidence.code === 'string' ? evidence.code : null;
  }

  private boundUniversityOutcome(bankId: string): Record<string, unknown> | null {
    if (!this._outcomeEvidence || typeof this._outcomeEvidence !== 'object') return null;
    const evidence = { ...this._outcomeEvidence } as Record<string, unknown>;
    if (
      !this._requestFingerprint ||
      evidence.bankId !== bankId ||
      evidence.paymentId !== this.id ||
      evidence.requestFingerprint !== this._requestFingerprint
    )
      return null;
    return evidence;
  }

  otpEligibility(payerId: string): 'WRONG_PAYER' | 'FINALIZED' | 'ELIGIBLE' {
    if (this.payerId !== payerId.toLowerCase()) return 'WRONG_PAYER';
    return this.status === 'PENDING_OTP' ? 'ELIGIBLE' : 'FINALIZED';
  }

  applyOtpEvidence(payerId: string, evidence: OtpEvidence, now: Date): OtpDecision {
    const eligibility = this.otpEligibility(payerId);
    if (eligibility === 'WRONG_PAYER') return eligibility;
    if (eligibility === 'FINALIZED') {
      if (
        evidence === 'LOCKED' &&
        this.status === 'FAILED' &&
        this.failureCode === 'OTP_ATTEMPTS_EXCEEDED'
      )
        return 'ALREADY_LOCKED';
      return evidence === 'VERIFIED' &&
        ['PROCESSING', 'AWAITING_UNIVERSITY', 'SUCCEEDED'].includes(this.status)
        ? 'ALREADY_ACTIVATED'
        : 'FINALIZED';
    }
    switch (evidence) {
      case 'VERIFIED':
        this.markProcessing();
        return 'ACTIVATED';
      case 'LOCKED':
        this.markFailed('OTP_ATTEMPTS_EXCEEDED', now);
        return 'OTP_ATTEMPTS_EXCEEDED';
      case 'MISSING':
      case 'EXPIRED':
        // A legacy missing challenge can expire only against the locked window.
        if (evidence === 'MISSING' && !this.isOtpWindowExpired(now)) return 'REISSUE';
        this.markExpired(now);
        return 'OTP_EXPIRED';
    }
  }

  isOtpWindowExpired(now: Date): boolean {
    return Boolean(this._otpExpiresAt && now.getTime() >= this._otpExpiresAt.getTime());
  }

  updateOtpWindow(expiresAt: Date, generation?: number): boolean {
    if (this._status !== 'PENDING_OTP') {
      throw new DomainInvariantViolation(
        `Cannot reissue OTP window when payment status is ${this._status}`,
      );
    }
    if (this._otpGeneration !== null && (!generation || generation <= this._otpGeneration))
      return false;
    this._otpExpiresAt = new Date(expiresAt);
    this._otpGeneration = generation || null;
    this._version += 1;
    return true;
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
    };
  }

  markProcessing(): void {
    this._state.markProcessing(this.stateContext);
  }

  revalidateTuition(current: PayableTuition | null): TuitionRevalidationOutcome {
    return this._state.revalidateTuition(this.stateContext, current);
  }

  canConfirmReservation(): boolean {
    return (
      this.status === 'PROCESSING' &&
      (this._outcomeEvidence === null || this._outcomeEvidence === undefined)
    );
  }

  placeHold(deadline: Date, envelope: unknown, fingerprint: string): void {
    this._state.placeHold(this.stateContext, deadline, envelope, fingerprint);
  }

  markFailed(failureCode: string, now: Date): void {
    if (
      this._outcomeEvidence &&
      typeof this._outcomeEvidence === 'object' &&
      'outcome' in this._outcomeEvidence &&
      this._outcomeEvidence.outcome === 'ACCEPTED'
    ) {
      throw new DomainInvariantViolation('Accepted tuition requires forward recovery');
    }
    this._state.markFailed(this.stateContext, failureCode, now);
  }

  markExpired(now: Date): void {
    this._state.markExpired(this.stateContext, now);
  }

  canPostJournal(capture: ParticipantEvidence | null, bankId: string): boolean {
    return (
      this.hasBoundUniversityAcceptance(bankId) &&
      confirmsReservationState(this, capture, 'CAPTURED')
    );
  }

  canCompleteFromEvidence(
    capture: ParticipantEvidence | null,
    journal: ParticipantEvidence | null,
    bankId: string,
  ): journal is Extract<ParticipantEvidence, { kind: 'JOURNAL' }> {
    return (
      this.canPostJournal(capture, bankId) &&
      journal?.kind === 'JOURNAL' &&
      confirmsLedgerCapture(this, journal)
    );
  }

  completeFromParticipantEvidence(
    capture: ParticipantEvidence | null,
    journal: Extract<ParticipantEvidence, { kind: 'JOURNAL' }>,
    bankId: string,
    now: Date,
  ): void {
    if (!this.canCompleteFromEvidence(capture, journal, bankId)) {
      throw new DomainInvariantViolation(
        'Payment completion requires bound University acceptance, Account capture and a matching Ledger journal',
      );
    }
    this._status = 'SUCCEEDED';
    this._state = resolvePaymentState('SUCCEEDED');
    this._completedAt = new Date(now);
    this._version += 1;
  }
}
