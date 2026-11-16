import { MAX_PG_BIGINT, NON_NEGATIVE_VND_AMOUNT_REGEX } from '@ibanking/contracts';

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class CustomerDomainViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomerDomainViolation';
    Object.setPrototypeOf(this, CustomerDomainViolation.prototype);
  }
}

function parseNonNegativeInt64(raw: bigint | string, field: string): bigint {
  let value: bigint;
  if (typeof raw === 'bigint') {
    value = raw;
  } else {
    if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(raw)) {
      throw new CustomerDomainViolation(`${field} must be a non-negative integer amount`);
    }
    value = BigInt(raw);
  }
  if (value < 0n || value > MAX_PG_BIGINT) {
    throw new CustomerDomainViolation(`${field} must be within PostgreSQL signed bigint range`);
  }
  return value;
}

export class CustomerIdentity {
  private constructor(
    private readonly fullName: string,
    private readonly phone: string,
    private readonly email: string,
  ) {}

  static reconstitute(input: { fullName: string; phone: string; email: string }): CustomerIdentity {
    const fullName = input.fullName.trim();
    const phone = input.phone.trim();
    const email = input.email.trim();
    if (!fullName || !phone || !email) {
      throw new CustomerDomainViolation('Customer profile fields must not be empty');
    }
    if (!SIMPLE_EMAIL_REGEX.test(email)) {
      throw new CustomerDomainViolation('Customer email must be a valid email address');
    }
    return new CustomerIdentity(fullName, phone, email);
  }

  toProfile(): { fullName: string; phone: string; email: string } {
    return {
      fullName: this.fullName,
      phone: this.phone,
      email: this.email,
    };
  }
}

export class CustomerWallet {
  private constructor(
    private readonly posted: bigint,
    private readonly reserved: bigint,
  ) {}

  static reconstitute(input: {
    postedBalanceVnd: bigint | string;
    reservedVnd: bigint | string;
  }): CustomerWallet {
    const posted = parseNonNegativeInt64(input.postedBalanceVnd, 'postedBalanceVnd');
    const reserved = parseNonNegativeInt64(input.reservedVnd, 'reservedVnd');
    if (reserved > posted) {
      throw new CustomerDomainViolation('Reserved balance cannot exceed posted balance');
    }
    return new CustomerWallet(posted, reserved);
  }

  get postedBalanceVnd(): bigint {
    return this.posted;
  }

  get reservedBalanceVnd(): bigint {
    return this.reserved;
  }

  get availableBalanceVnd(): bigint {
    return this.posted - this.reserved;
  }

  canCover(amountVnd: bigint): boolean {
    return amountVnd >= 0n && this.availableBalanceVnd >= amountVnd;
  }

  toSnapshot(): { postedBalanceVnd: string; availableBalanceVnd: string } {
    return {
      postedBalanceVnd: this.posted.toString(),
      availableBalanceVnd: this.availableBalanceVnd.toString(),
    };
  }
}

const USERNAME_REGEX = /^[A-Za-z0-9._-]{2,64}$/;

export type CustomerAccountSummary = {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd: string;
  reservedVnd: string;
  availableBalanceVnd: string;
};

/**
 * Rich Aggregate Root encapsulating a Banking payer customer and their VND wallet.
 * Enforces INV-001 (postedBalanceVnd >= reservedVnd >= 0) across admin mutations.
 */
export class CustomerAccount {
  private constructor(
    private readonly _customerId: string,
    private readonly _accountId: string,
    private readonly _username: string,
    private _identity: CustomerIdentity,
    private _wallet: CustomerWallet,
  ) {}

  static create(input: {
    customerId: string;
    accountId: string;
    username: string;
    fullName: string;
    phone: string;
    email: string;
    postedBalanceVnd?: bigint | string;
  }): CustomerAccount {
    const username = input.username.trim();
    if (!USERNAME_REGEX.test(username)) {
      throw new CustomerDomainViolation(
        'Username must be 2–64 characters using letters, numbers, dots, underscores, or hyphens',
      );
    }
    return new CustomerAccount(
      input.customerId.toLowerCase(),
      input.accountId.toLowerCase(),
      username,
      CustomerIdentity.reconstitute({
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
      }),
      CustomerWallet.reconstitute({
        postedBalanceVnd: input.postedBalanceVnd ?? 0n,
        reservedVnd: 0n,
      }),
    );
  }

  static reconstitute(input: {
    customerId: string;
    accountId: string;
    username: string;
    fullName: string;
    phone: string;
    email: string;
    postedBalanceVnd: bigint | string;
    reservedVnd: bigint | string;
  }): CustomerAccount {
    const username = input.username.trim();
    if (!USERNAME_REGEX.test(username)) {
      throw new CustomerDomainViolation('Persisted customer username is invalid');
    }
    return new CustomerAccount(
      input.customerId.toLowerCase(),
      input.accountId.toLowerCase(),
      username,
      CustomerIdentity.reconstitute({
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
      }),
      CustomerWallet.reconstitute({
        postedBalanceVnd: input.postedBalanceVnd,
        reservedVnd: input.reservedVnd,
      }),
    );
  }

  get customerId(): string {
    return this._customerId;
  }

  get accountId(): string {
    return this._accountId;
  }

  get username(): string {
    return this._username;
  }

  updateProfile(patch: { fullName?: string; phone?: string; email?: string }): void {
    const current = this._identity.toProfile();
    this._identity = CustomerIdentity.reconstitute({
      fullName: patch.fullName ?? current.fullName,
      phone: patch.phone ?? current.phone,
      email: patch.email ?? current.email,
    });
  }

  /**
   * Sets a new posted balance while preserving all currently reserved settlement holds (INV-001).
   */
  setPostedBalance(nextPostedBalanceVnd: bigint | string): void {
    this._wallet = CustomerWallet.reconstitute({
      postedBalanceVnd: nextPostedBalanceVnd,
      reservedVnd: this._wallet.reservedBalanceVnd,
    });
  }

  toSummary(): CustomerAccountSummary {
    const profile = this._identity.toProfile();
    return {
      customerId: this._customerId,
      accountId: this._accountId,
      username: this._username,
      fullName: profile.fullName,
      phone: profile.phone,
      email: profile.email,
      postedBalanceVnd: this._wallet.postedBalanceVnd.toString(),
      reservedVnd: this._wallet.reservedBalanceVnd.toString(),
      availableBalanceVnd: this._wallet.availableBalanceVnd.toString(),
    };
  }
}
