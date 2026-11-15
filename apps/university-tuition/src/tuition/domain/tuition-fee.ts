import { MAX_PG_BIGINT } from '@ibanking/contracts';
import { DomainInvariantViolation } from './domain-error';

/**
 * TuitionFee Value Object representing an immutable tuition debt amount in VND.
 * Owned exclusively by the University Tuition bounded context.
 */
export class TuitionFee {
  private readonly _amount: bigint;

  private constructor(amount: bigint) {
    if (amount < 0n) {
      throw new DomainInvariantViolation(
        `Tuition fee cannot be negative, received: ${amount.toString()}`,
      );
    }
    if (amount > MAX_PG_BIGINT) {
      throw new DomainInvariantViolation(
        `Tuition fee exceeds PostgreSQL BIGINT maximum, received: ${amount.toString()}`,
      );
    }
    this._amount = amount;
  }

  public static from(value: bigint | number | string): TuitionFee {
    if (typeof value === 'bigint') {
      return new TuitionFee(value);
    }
    if (typeof value === 'number') {
      if (!Number.isInteger(value)) {
        throw new DomainInvariantViolation(
          `Tuition fee must be an integer, received float: ${value}`,
        );
      }
      return new TuitionFee(BigInt(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!/^(0|[1-9][0-9]{0,18})$/.test(trimmed)) {
        throw new DomainInvariantViolation(`Invalid string format for tuition fee: "${value}"`);
      }
      return new TuitionFee(BigInt(trimmed));
    }
    throw new DomainInvariantViolation('Unsupported tuition fee type');
  }

  get amount(): bigint {
    return this._amount;
  }

  public equals(other: TuitionFee | string | bigint): boolean {
    const compare = other instanceof TuitionFee ? other._amount : TuitionFee.from(other)._amount;
    return this._amount === compare;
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
