export type DeliveryKind = 'OTP_EMAIL' | 'RECEIPT_EMAIL';

export type DeliveryStatus =
  'IN_PROGRESS' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN' | 'SKIPPED_EXPIRED' | 'DLQ';

const TERMINAL_STATUSES: ReadonlySet<DeliveryStatus> = new Set([
  'ACCEPTED_BY_SMTP',
  'SKIPPED_EXPIRED',
  'DLQ',
]);

export type EmailSendResult =
  | { readonly kind: 'sent' }
  | { readonly kind: 'skipped'; readonly reason: string }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly recordedStatus?: 'FAILED' | 'UNKNOWN';
    };

export interface EmailDeliveryProps {
  readonly dedupeKey: string;
  readonly kind: DeliveryKind;
  readonly paymentId: string;
  readonly recipientEmail: string;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly updatedAt: Date;
  readonly leaseUntil?: Date | null;
  readonly jobAttempt?: number | null;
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
    private _leaseUntil: Date | null = null,
    private _jobAttempt: number | null = null,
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
    now: Date,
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
      now,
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
      props.leaseUntil ?? null,
      props.jobAttempt ?? null,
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

  get leaseUntil(): Date | null {
    return this._leaseUntil && new Date(this._leaseUntil);
  }

  get jobAttempt(): number | null {
    return this._jobAttempt;
  }

  claim(attempt: number, now: Date, leaseMs: number): 'CLAIMED' | 'BUSY' | 'HANDLED' {
    if (
      this.isTerminal() ||
      (this._jobAttempt !== null &&
        (attempt < this._jobAttempt ||
          (attempt === this._jobAttempt && this._status !== 'IN_PROGRESS')))
    )
      return 'HANDLED';
    if (this._leaseUntil && this._leaseUntil > now) return 'BUSY';
    if (this._jobAttempt !== null || this._status !== 'UNKNOWN' || this._lastError !== null) {
      this._attempts += 1;
    }
    this._jobAttempt = attempt;
    this._leaseUntil = new Date(now.getTime() + leaseMs);
    this._status = 'IN_PROGRESS';
    this._updatedAt = now;
    return 'CLAIMED';
  }

  private ownsClaim(generation: number, now: Date): boolean {
    return (
      this._status === 'IN_PROGRESS' &&
      this._attempts === generation &&
      this._leaseUntil !== null &&
      this._leaseUntil > now
    );
  }

  isTerminal(): boolean {
    return TERMINAL_STATUSES.has(this._status);
  }

  complete(generation: number, now: Date, result: EmailSendResult, exhausted: boolean): boolean {
    if (!this.ownsClaim(generation, now)) return false;

    this._leaseUntil = null;
    this._updatedAt = now;
    if (result.kind === 'sent') {
      this._status = 'ACCEPTED_BY_SMTP';
      this._lastError = null;
    } else {
      this._status =
        result.kind === 'skipped'
          ? 'SKIPPED_EXPIRED'
          : exhausted
            ? 'DLQ'
            : (result.recordedStatus ?? 'FAILED');
      this._lastError = result.reason.slice(0, 512);
    }
    return true;
  }
}
