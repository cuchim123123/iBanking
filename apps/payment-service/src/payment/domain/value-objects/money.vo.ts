import { DomainInvariantViolation } from '../payment.entity';

export class Money {
  private constructor(private readonly _amountVnd: bigint) {}

  static positive(raw: bigint | string | number): Money {
    const value = typeof raw === 'bigint' ? raw : BigInt(raw);
    if (value <= 0n) {
      throw new DomainInvariantViolation('Payment amount must be strictly positive');
    }
    return new Money(value);
  }

  get amountVnd(): bigint {
    return this._amountVnd;
  }

  equals(other: Money): boolean {
    return this._amountVnd === other._amountVnd;
  }

  toBigInt(): bigint {
    return this._amountVnd;
  }

  toString(): string {
    return this._amountVnd.toString();
  }
}
