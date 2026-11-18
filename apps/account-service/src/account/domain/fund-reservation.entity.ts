import { CustomerDomainViolation, parseNonNegativeInt64 } from './customer.entity';

export type ReservationStatus = 'ACTIVE' | 'CAPTURED' | 'RELEASED';

export class FundReservation {
  private constructor(
    private readonly _id: string,
    private readonly _accountId: string,
    private readonly _amountVnd: bigint,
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
    const amount = parseNonNegativeInt64(input.amountVnd, 'amountVnd');
    if (amount <= 0n) {
      throw new CustomerDomainViolation('Reservation amount must be strictly positive');
    }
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
    const amount = parseNonNegativeInt64(input.amountVnd, 'amountVnd');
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
    return this._amountVnd;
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
