import { MAX_PG_BIGINT, NON_NEGATIVE_VND_AMOUNT_REGEX } from '@ibanking/contracts';

export class AccountDomainViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomerDomainViolation';
    Object.setPrototypeOf(this, AccountDomainViolation.prototype);
  }
}

export class Money {
  private constructor(private readonly _amountVnd: bigint) {}

  static zero(): Money {
    return new Money(0n);
  }

  static from(raw: bigint | string | number, field = 'amountVnd'): Money {
    let value: bigint;
    if (typeof raw === 'bigint') {
      value = raw;
    } else if (typeof raw === 'number') {
      if (!Number.isInteger(raw) || raw < 0) {
        throw new AccountDomainViolation(`${field} must be a non-negative integer amount`);
      }
      value = BigInt(raw);
    } else if (typeof raw === 'string') {
      if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(raw)) {
        throw new AccountDomainViolation(`${field} must be a non-negative integer amount`);
      }
      value = BigInt(raw);
    } else {
      throw new AccountDomainViolation(`${field} must be a non-negative integer amount`);
    }

    if (value < 0n || value > MAX_PG_BIGINT) {
      throw new AccountDomainViolation(`${field} must be within PostgreSQL signed bigint range`);
    }
    return new Money(value);
  }

  static positive(raw: bigint | string | number, field = 'amountVnd'): Money {
    const money = Money.from(raw, field);
    if (money.isZero()) {
      throw new AccountDomainViolation(`${field} must be strictly positive`);
    }
    return money;
  }

  get amountVnd(): bigint {
    return this._amountVnd;
  }

  isZero(): boolean {
    return this._amountVnd === 0n;
  }

  isLessThan(other: Money): boolean {
    return this._amountVnd < other._amountVnd;
  }

  equals(other: Money): boolean {
    return this._amountVnd === other._amountVnd;
  }

  add(other: Money): Money {
    return Money.from(this._amountVnd + other._amountVnd, 'sumAmountVnd');
  }

  subtract(other: Money): Money {
    if (this._amountVnd < other._amountVnd) {
      throw new AccountDomainViolation('Subtraction would produce negative Money (INV-001)');
    }
    return new Money(this._amountVnd - other._amountVnd);
  }

  toBigInt(): bigint {
    return this._amountVnd;
  }

  toString(): string {
    return this._amountVnd.toString();
  }
}
