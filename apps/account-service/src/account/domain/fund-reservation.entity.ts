import { Money } from './value-objects/money.vo';

export class ReservationIdentityConflict extends Error {}

export type ReservationStatus = 'ACTIVE' | 'CAPTURED' | 'RELEASED';

export type ReserveEvaluation =
  | { kind: 'CONFLICT'; reservationId: string }
  | { kind: 'ALREADY_CAPTURED'; reservationId: string }
  | { kind: 'ALREADY_RELEASED'; reservationId: string }
  | { kind: 'ALREADY_RESERVED'; reservationId: string };

export type CaptureAttemptDecision =
  | { kind: 'AMOUNT_MISMATCH' }
  | { kind: 'ALREADY_CAPTURED'; capturedAmountVnd: bigint; capturedAtIso: string }
  | { kind: 'RESERVATION_RELEASED' }
  | {
      kind: 'CAPTURED';
      capturedAmountVnd: bigint;
      capturedAtIso: string;
      reservation: FundReservation;
    };

export type ReleaseAttemptDecision =
  | { kind: 'ALREADY_RELEASED'; releasedAtIso: string }
  | { kind: 'ALREADY_CAPTURED' }
  | { kind: 'RELEASED'; amountVnd: bigint; releasedAtIso: string; reservation: FundReservation };

/**
 * Child entity owned by the `Account` aggregate root representing a payment hold.
 * Loaded and persisted within the owning `Account`'s transactional boundary (scoped by `paymentId`
 * to avoid loading unbounded historical holds).
 */
export class FundReservation {
  private constructor(
    private readonly _id: string,
    private readonly _accountId: string,
    private readonly _amount: Money,
    private readonly _status: ReservationStatus,
    private readonly _reason: string | null,
    private readonly _createdAt: Date,
    private readonly _expiresAt: Date,
    private readonly _resolvedAt: Date | null,
  ) {}

  static create(input: {
    id: string;
    accountId: string;
    amountVnd: bigint | string | number;
    ttlSeconds?: number;
    now?: Date;
  }): FundReservation {
    const amount = Money.positive(input.amountVnd, 'amountVnd');
    const now = input.now ?? new Date();
    const ttlSeconds = input.ttlSeconds ?? 900; // 15 minutes default
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    return new FundReservation(
      input.id.toLowerCase(),
      input.accountId.toLowerCase(),
      amount,
      'ACTIVE',
      null,
      new Date(now),
      expiresAt,
      null,
    );
  }

  static reconstitute(input: {
    id: string;
    accountId: string;
    amountVnd: bigint | string | number;
    status: ReservationStatus;
    reason: string | null;
    createdAt: Date;
    expiresAt: Date;
    resolvedAt: Date | null;
  }): FundReservation {
    const amount = Money.positive(input.amountVnd, 'amountVnd');
    if ((input.status === 'ACTIVE') !== (input.resolvedAt === null)) {
      throw new ReservationIdentityConflict(
        'Reservation state does not match its durable resolution',
      );
    }
    return new FundReservation(
      input.id.toLowerCase(),
      input.accountId.toLowerCase(),
      amount,
      input.status,
      input.reason,
      new Date(input.createdAt),
      new Date(input.expiresAt),
      input.resolvedAt && new Date(input.resolvedAt),
    );
  }

  get id(): string {
    return this._id;
  }

  get accountId(): string {
    return this._accountId;
  }

  get amountVnd(): bigint {
    return this._amount.toBigInt();
  }

  get amount(): Money {
    return this._amount;
  }

  get status(): ReservationStatus {
    return this._status;
  }

  get reason(): string | null {
    return this._reason;
  }

  get createdAt(): Date {
    return new Date(this._createdAt);
  }

  get expiresAt(): Date {
    return new Date(this._expiresAt);
  }

  get resolvedAt(): Date | null {
    return this._resolvedAt && new Date(this._resolvedAt);
  }

  isExpired(now: Date = new Date()): boolean {
    return this._status === 'ACTIVE' && now.getTime() >= this._expiresAt.getTime();
  }

  assertOwner(input: { paymentId: string; accountId?: string; amountVnd?: string }): void {
    if (
      this._id !== input.paymentId.toLowerCase() ||
      (input.accountId !== undefined && this._accountId !== input.accountId.toLowerCase()) ||
      (input.amountVnd !== undefined &&
        !this._amount.equals(Money.from(input.amountVnd, 'amountVnd')))
    ) {
      throw new ReservationIdentityConflict('Reservation does not match the command identity');
    }
  }

  private requiredResolvedAt(): string {
    if (!this._resolvedAt)
      throw new ReservationIdentityConflict('Missing durable reservation resolution time');
    return this._resolvedAt.toISOString();
  }

  assertCapturedEvidence(amountVnd: bigint, capturedAtIso: string): void {
    if (
      this._status !== 'CAPTURED' ||
      this._amount.toBigInt() !== amountVnd ||
      this._resolvedAt?.getTime() !== Date.parse(capturedAtIso)
    ) {
      throw new ReservationIdentityConflict(
        'Cached capture reply disagrees with the durable reservation',
      );
    }
  }

  assertReleasedEvidence(reason: string, releasedAtIso: string): void {
    if (
      this._status !== 'RELEASED' ||
      this._reason !== reason ||
      this._resolvedAt?.getTime() !== Date.parse(releasedAtIso)
    ) {
      throw new ReservationIdentityConflict(
        'Cached release reply disagrees with the durable reservation',
      );
    }
  }

  evaluateDuplicateReserve(accountId: string, amount: Money): ReserveEvaluation {
    if (this._accountId !== accountId.toLowerCase() || !this._amount.equals(amount)) {
      return { kind: 'CONFLICT', reservationId: this._id };
    }
    switch (this._status) {
      case 'CAPTURED':
        return { kind: 'ALREADY_CAPTURED', reservationId: this._id };
      case 'RELEASED':
        return { kind: 'ALREADY_RELEASED', reservationId: this._id };
      case 'ACTIVE':
        return { kind: 'ALREADY_RESERVED', reservationId: this._id };
    }
  }

  tryCapture(requestedAmount: Money, now: Date = new Date()): CaptureAttemptDecision {
    if (!requestedAmount.equals(this._amount)) {
      return { kind: 'AMOUNT_MISMATCH' };
    }
    switch (this._status) {
      case 'CAPTURED':
        return {
          kind: 'ALREADY_CAPTURED',
          capturedAmountVnd: this._amount.toBigInt(),
          capturedAtIso: this.requiredResolvedAt(),
        };
      case 'RELEASED':
        return { kind: 'RESERVATION_RELEASED' };
      case 'ACTIVE':
        return {
          kind: 'CAPTURED',
          capturedAmountVnd: this._amount.toBigInt(),
          capturedAtIso: now.toISOString(),
          reservation: new FundReservation(
            this._id,
            this._accountId,
            this._amount,
            'CAPTURED',
            null,
            this._createdAt,
            this._expiresAt,
            new Date(now),
          ),
        };
    }
  }

  tryRelease(reason: string, now: Date = new Date()): ReleaseAttemptDecision {
    switch (this._status) {
      case 'RELEASED':
        if (this._reason !== reason)
          throw new ReservationIdentityConflict('Release reason differs from the committed reason');
        return {
          kind: 'ALREADY_RELEASED',
          releasedAtIso: this.requiredResolvedAt(),
        };
      case 'CAPTURED':
        return { kind: 'ALREADY_CAPTURED' };
      case 'ACTIVE':
        return {
          kind: 'RELEASED',
          amountVnd: this._amount.toBigInt(),
          releasedAtIso: now.toISOString(),
          reservation: new FundReservation(
            this._id,
            this._accountId,
            this._amount,
            'RELEASED',
            reason,
            this._createdAt,
            this._expiresAt,
            new Date(now),
          ),
        };
    }
  }
}
