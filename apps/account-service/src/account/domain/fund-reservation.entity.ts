import { CustomerDomainViolation } from './customer.entity';
import { Money } from './value-objects/money.vo';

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
  | { kind: 'CAPTURED'; capturedAmountVnd: bigint; capturedAtIso: string };

export type ReleaseAttemptDecision =
  | { kind: 'ALREADY_RELEASED'; releasedAtIso: string }
  | { kind: 'ALREADY_CAPTURED' }
  | { kind: 'RELEASED'; amountVnd: bigint; releasedAtIso: string };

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
    private _status: ReservationStatus,
    private _reason: string | null,
    private readonly _createdAt: Date,
    private readonly _expiresAt: Date,
    private _resolvedAt: Date | null,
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
      now,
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
    return new FundReservation(
      input.id.toLowerCase(),
      input.accountId.toLowerCase(),
      amount,
      input.status,
      input.reason,
      input.createdAt,
      input.expiresAt,
      input.resolvedAt,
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
    return this._createdAt;
  }

  get expiresAt(): Date {
    return this._expiresAt;
  }

  get resolvedAt(): Date | null {
    return this._resolvedAt;
  }

  isExpired(now: Date = new Date()): boolean {
    return this._status === 'ACTIVE' && now.getTime() >= this._expiresAt.getTime();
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
          capturedAtIso: (this._resolvedAt ?? now).toISOString(),
        };
      case 'RELEASED':
        return { kind: 'RESERVATION_RELEASED' };
      case 'ACTIVE':
        this._status = 'CAPTURED';
        this._resolvedAt = now;
        return {
          kind: 'CAPTURED',
          capturedAmountVnd: this._amount.toBigInt(),
          capturedAtIso: now.toISOString(),
        };
    }
  }

  tryRelease(reason: string, now: Date = new Date()): ReleaseAttemptDecision {
    switch (this._status) {
      case 'RELEASED':
        return {
          kind: 'ALREADY_RELEASED',
          releasedAtIso: (this._resolvedAt ?? now).toISOString(),
        };
      case 'CAPTURED':
        return { kind: 'ALREADY_CAPTURED' };
      case 'ACTIVE':
        this._status = 'RELEASED';
        this._reason = reason;
        this._resolvedAt = now;
        return {
          kind: 'RELEASED',
          amountVnd: this._amount.toBigInt(),
          releasedAtIso: now.toISOString(),
        };
    }
  }

  capture(now: Date = new Date()): void {
    if (this._status !== 'ACTIVE') {
      throw new CustomerDomainViolation(
        `Cannot capture reservation in status ${this._status}; must be ACTIVE`,
      );
    }
    this._status = 'CAPTURED';
    this._resolvedAt = now;
  }

  release(reason: string, now: Date = new Date()): void {
    if (this._status !== 'ACTIVE') {
      throw new CustomerDomainViolation(
        `Cannot release reservation in status ${this._status}; must be ACTIVE`,
      );
    }
    this._status = 'RELEASED';
    this._reason = reason;
    this._resolvedAt = now;
  }
}
