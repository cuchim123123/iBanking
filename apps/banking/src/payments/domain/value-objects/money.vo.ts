import { MAX_PG_BIGINT, NON_NEGATIVE_VND_AMOUNT_REGEX } from '@ibanking/contracts';
import { DomainInvariantViolation } from '../errors/domain-error';

/**
 * Money Value Object for Banking operations.
 *
 * Enforces integer VND (bigint), non-negative balances within signed PostgreSQL BIGINT range,
 * and strict financial invariants. Eliminates floating-point imprecision and primitive obsession.
 */
export class Money {
  private readonly _amount: bigint;

  private constructor(amount: bigint) {
    if (amount < 0n) {
      throw new DomainInvariantViolation(
        `Monetary amount cannot be negative, received: ${amount.toString()}`,
      );
    }
    if (amount > MAX_PG_BIGINT) {
      throw new DomainInvariantViolation(
        `Monetary amount exceeds PostgreSQL BIGINT maximum, received: ${amount.toString()}`,
      );
    }
    this._amount = amount;
  }

  public static zero(): Money {
    return new Money(0n);
  }

  public static from(value: bigint | number | string): Money {
    if (typeof value === 'bigint') {
      return new Money(value);
    }
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) {
        throw new DomainInvariantViolation(
          `Monetary amount must be a safe integer, received: ${value}`,
        );
      }
      return new Money(BigInt(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(trimmed)) {
        throw new DomainInvariantViolation(`Invalid string format for monetary amount: "${value}"`);
      }
      return new Money(BigInt(trimmed));
    }
    throw new DomainInvariantViolation('Unsupported monetary amount type');
  }

  get amount(): bigint {
    return this._amount;
  }

  public add(other: Money): Money {
    return new Money(this._amount + other._amount);
  }

  public subtract(other: Money): Money {
    if (this._amount < other._amount) {
      throw new DomainInvariantViolation(
        `Cannot subtract ${other.toString()} from ${this.toString()} without resulting in a negative balance.`,
      );
    }
    return new Money(this._amount - other._amount);
  }

  public canAfford(required: Money): boolean {
    return this._amount >= required._amount;
  }

  public equals(other: Money): boolean {
    return this._amount === other._amount;
  }

  public isZero(): boolean {
    return this._amount === 0n;
  }

  public toString(): string {
    return this._amount.toString();
  }

  public toJSON(): string {
    return this.toString();
  }
}
