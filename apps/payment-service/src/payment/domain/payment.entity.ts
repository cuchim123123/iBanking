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
  ) {
    if (this._amountVnd <= 0n) {
      throw new DomainInvariantViolation('Payment amount must be strictly positive');
    }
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
    );
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get completedAt(): Date | null {
    return this._completedAt;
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

  get outcomeEvidence(): unknown {
    return this._outcomeEvidence;
  }

  markProcessing(): void {
    if (this._status !== 'PENDING_OTP') {
      throw new DomainInvariantViolation(
        `Cannot transition to PROCESSING from current status ${this._status}`,
      );
    }
    this._status = 'PROCESSING';
    this._version += 1;
  }

  revalidateTuition(
    current: PayableTuition | null,
  ): 'ELIGIBLE' | 'INVOICE_NOT_FOUND' | 'INVOICE_ALREADY_PAID' | 'OBLIGATION_CHANGED' {
    if (this._status !== 'PROCESSING') {
      throw new DomainInvariantViolation('Only a PROCESSING payment can revalidate tuition');
    }
    if (!current) return 'INVOICE_NOT_FOUND';
    if (current.status === 'PAID') return 'INVOICE_ALREADY_PAID';

    const matches =
      current.obligationId.toLowerCase() === this._obligationId.toLowerCase() &&
      BigInt(current.amountVnd) === this._amountVnd &&
      current.version === this._obligationVersion;

    return matches ? 'ELIGIBLE' : 'OBLIGATION_CHANGED';
  }

  placeHold(deadline: Date, envelope: unknown, fingerprint: string): void {
    if (this._status !== 'PROCESSING') {
      throw new DomainInvariantViolation('Only a PROCESSING payment can place a hold');
    }
    this._status = 'AWAITING_UNIVERSITY';
    this._acceptUntil = deadline;
    this._requestEnvelope = envelope;
    this._requestFingerprint = fingerprint;
    this._version += 1;
  }

  markFailed(failureCode: string): void {
    if (this._status === 'SUCCEEDED' || this._status === 'EXPIRED') {
      throw new DomainInvariantViolation(`Cannot fail an already ${this._status} payment`);
    }
    this._status = 'FAILED';
    this._failureCode = failureCode;
    this._version += 1;
  }

  markExpired(): void {
    if (this._status !== 'PENDING_OTP') {
      throw new DomainInvariantViolation('Only a PENDING_OTP payment can expire');
    }
    this._status = 'EXPIRED';
    this._version += 1;
  }

  markSucceeded(evidence: unknown): void {
    if (this._status !== 'AWAITING_UNIVERSITY' && this._status !== 'PROCESSING') {
      throw new DomainInvariantViolation(
        `Cannot succeed payment from current status ${this._status}`,
      );
    }
    this._status = 'SUCCEEDED';
    this._outcomeEvidence = evidence;
    this._version += 1;
  }
}
