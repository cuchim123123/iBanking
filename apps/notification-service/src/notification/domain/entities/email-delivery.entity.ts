export type DeliveryKind = 'OTP_EMAIL' | 'RECEIPT_EMAIL';

export type DeliveryStatus =
  'IN_PROGRESS' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';

const TERMINAL_STATUSES: ReadonlySet<DeliveryStatus> = new Set([
  'ACCEPTED_BY_SMTP',
  'SKIPPED_EXPIRED',
  'DLQ',
]);

export interface EmailDeliveryProps {
  readonly dedupeKey: string;
  readonly kind: DeliveryKind;
  readonly paymentId: string;
  readonly recipientEmail: string;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly updatedAt: Date;
}

export class EmailDelivery {
  private _status: DeliveryStatus;
  private _attempts: number;
  private _lastError: string | null;
  private _updatedAt: Date;

  private constructor(
    private readonly _dedupeKey: string,
    private readonly _kind: DeliveryKind,
    private readonly _paymentId: string,
    private readonly _recipientEmail: string,
    status: DeliveryStatus,
    attempts: number,
    lastError: string | null,
    updatedAt: Date,
  ) {
    this._status = status;
    this._attempts = attempts;
    this._lastError = lastError;
    this._updatedAt = updatedAt;
  }

  static create(
    kind: DeliveryKind,
    paymentId: string,
    recipientEmail: string,
    customDedupeKey?: string,
  ): EmailDelivery {
    if (!paymentId || paymentId.trim().length === 0) {
      throw new Error('paymentId is required to create EmailDelivery');
    }
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new Error('valid recipientEmail is required to create EmailDelivery');
    }

    const dedupeKey = customDedupeKey?.trim() || `${kind}:${paymentId.toLowerCase()}`;
    return new EmailDelivery(
      dedupeKey,
      kind,
      paymentId.toLowerCase(),
      recipientEmail.trim().toLowerCase(),
      'UNKNOWN',
      1,
      null,
      new Date(),
    );
  }

  static reconstitute(props: EmailDeliveryProps): EmailDelivery {
    return new EmailDelivery(
      props.dedupeKey,
      props.kind,
      props.paymentId,
      props.recipientEmail,
      props.status,
      props.attempts,
      props.lastError,
      props.updatedAt,
    );
  }

  get dedupeKey(): string {
    return this._dedupeKey;
  }

  get kind(): DeliveryKind {
    return this._kind;
  }

  get paymentId(): string {
    return this._paymentId;
  }

  get recipientEmail(): string {
    return this._recipientEmail;
  }

  get status(): DeliveryStatus {
    return this._status;
  }

  get attempts(): number {
    return this._attempts;
  }

  get lastError(): string | null {
    return this._lastError;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  isTerminal(): boolean {
    return TERMINAL_STATUSES.has(this._status);
  }

  markInProgress(updatedAt = new Date()): void {
    if (this.isTerminal()) {
      return;
    }
    this._status = 'IN_PROGRESS';
    this._updatedAt = updatedAt;
  }

  recordSuccess(updatedAt = new Date()): void {
    if (this.isTerminal()) {
      return;
    }
    this._status = 'ACCEPTED_BY_SMTP';
    this._lastError = null;
    this._updatedAt = updatedAt;
  }

  recordFailure(
    reason: string,
    isExhausted: boolean,
    status: 'FAILED' | 'UNKNOWN' = 'FAILED',
    updatedAt = new Date(),
  ): void {
    if (this.isTerminal()) {
      return;
    }
    this._status = isExhausted ? 'DLQ' : status;
    this._lastError = reason.slice(0, 512);
    this._updatedAt = updatedAt;
  }

  recordSkipped(reason: string, updatedAt = new Date()): void {
    if (this.isTerminal()) {
      return;
    }
    this._status = 'SKIPPED_EXPIRED';
    this._lastError = reason.slice(0, 512);
    this._updatedAt = updatedAt;
  }

  incrementAttempt(): void {
    if (this.isTerminal()) {
      return;
    }
    this._attempts += 1;
  }
}
