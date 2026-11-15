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
