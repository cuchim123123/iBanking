import { CustomerDomainViolation, parseNonNegativeInt64 } from './customer.entity';

export type AccountRole = 'PAYER' | 'TUITION_POSTING';

export class Account {
  private constructor(
    private readonly _id: string,
    private readonly _customerId: string,
    private readonly _accountNumber: string,
    private readonly _role: AccountRole,
    private readonly _currency: string,
    private _postedBalanceVnd: bigint,
    private _reservedVnd: bigint,
    private readonly _createdAt: Date,
    private _updatedAt: Date,
  ) {
    this.assertInvariants();
  }

  static create(input: {
    id: string;
    customerId: string;
    accountNumber: string;
    role?: AccountRole;
    currency?: string;
    postedBalanceVnd?: bigint | string | number;
    createdAt?: Date;
  }): Account {
    const role = input.role ?? 'PAYER';
    const currency = input.currency ?? 'VND';
    const posted = parseNonNegativeInt64(input.postedBalanceVnd ?? 0n, 'postedBalanceVnd');
    const now = input.createdAt ?? new Date();
    return new Account(
      input.id.toLowerCase(),
      input.customerId.toLowerCase(),
      input.accountNumber.trim(),
      role,
      currency,
      posted,
      0n,
      now,
      now,
    );
  }

  static reconstitute(input: {
    id: string;
    customerId: string;
    accountNumber: string;
    role: AccountRole;
    currency: string;
    postedBalanceVnd: bigint | string | number;
    reservedVnd: bigint | string | number;
    createdAt: Date;
    updatedAt: Date;
  }): Account {
    const posted = parseNonNegativeInt64(input.postedBalanceVnd, 'postedBalanceVnd');
    const reserved = parseNonNegativeInt64(input.reservedVnd, 'reservedVnd');
    return new Account(
      input.id.toLowerCase(),
      input.customerId.toLowerCase(),
      input.accountNumber.trim(),
      input.role,
      input.currency,
      posted,
      reserved,
      input.createdAt,
      input.updatedAt,
    );
  }

  get id(): string {
    return this._id;
  }

  get customerId(): string {
    return this._customerId;
  }

  get accountNumber(): string {
    return this._accountNumber;
  }

  get role(): AccountRole {
    return this._role;
  }

  get currency(): string {
    return this._currency;
  }

  get postedBalanceVnd(): bigint {
    return this._postedBalanceVnd;
  }

  get reservedVnd(): bigint {
    return this._reservedVnd;
  }

  get availableBalanceVnd(): bigint {
    return this._postedBalanceVnd - this._reservedVnd;
  }

  get createdAt(): Date {
    return this._createdAt;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  canCover(amountVnd: bigint): boolean {
    return amountVnd > 0n && this.availableBalanceVnd >= amountVnd;
  }

  tryReserve(amountVnd: bigint, now: Date = new Date()): boolean {
    if (amountVnd <= 0n || this.availableBalanceVnd < amountVnd) {
      return false;
    }
    this._reservedVnd += amountVnd;
    this._updatedAt = now;
    this.assertInvariants();
    return true;
  }

  reserve(amountVnd: bigint): void {
    if (amountVnd <= 0n) {
      throw new CustomerDomainViolation('Reservation amount must be strictly positive');
    }
    if (this.availableBalanceVnd < amountVnd) {
      throw new CustomerDomainViolation('Insufficient available balance to cover reservation');
    }
    this._reservedVnd += amountVnd;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  capture(amountVnd: bigint): void {
    if (amountVnd <= 0n) {
      throw new CustomerDomainViolation('Capture amount must be strictly positive');
    }
    if (this._reservedVnd < amountVnd) {
      throw new CustomerDomainViolation('Capture amount cannot exceed currently reserved funds');
    }
    if (this._postedBalanceVnd < amountVnd) {
      throw new CustomerDomainViolation('Capture amount cannot exceed posted balance');
    }
    this._postedBalanceVnd -= amountVnd;
    this._reservedVnd -= amountVnd;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  release(amountVnd: bigint): void {
    if (amountVnd <= 0n) {
      throw new CustomerDomainViolation('Release amount must be strictly positive');
    }
    if (this._reservedVnd < amountVnd) {
      throw new CustomerDomainViolation('Release amount cannot exceed currently reserved funds');
    }
    this._reservedVnd -= amountVnd;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  credit(amountVnd: bigint): void {
    if (amountVnd <= 0n) {
      throw new CustomerDomainViolation('Credit amount must be strictly positive');
    }
    this._postedBalanceVnd += amountVnd;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  debit(amountVnd: bigint): void {
    if (amountVnd <= 0n) {
      throw new CustomerDomainViolation('Debit amount must be strictly positive');
    }
    if (this.availableBalanceVnd < amountVnd) {
      throw new CustomerDomainViolation('Insufficient available balance to debit');
    }
    this._postedBalanceVnd -= amountVnd;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  setPostedBalance(newPostedVnd: bigint | string | number): void {
    const nextPosted = parseNonNegativeInt64(newPostedVnd, 'postedBalanceVnd');
    if (nextPosted < this._reservedVnd) {
      throw new CustomerDomainViolation(
        'New posted balance cannot be lower than active fund reservations (INV-001 violation)',
      );
    }
    this._postedBalanceVnd = nextPosted;
    this._updatedAt = new Date();
    this.assertInvariants();
  }

  private assertInvariants(): void {
    if (this._postedBalanceVnd < 0n) {
      throw new CustomerDomainViolation('Posted balance cannot be negative (INV-001)');
    }
    if (this._reservedVnd < 0n) {
      throw new CustomerDomainViolation('Reserved balance cannot be negative (INV-001)');
    }
    if (this._reservedVnd > this._postedBalanceVnd) {
      throw new CustomerDomainViolation('Reserved balance cannot exceed posted balance (INV-001)');
    }
  }
}
