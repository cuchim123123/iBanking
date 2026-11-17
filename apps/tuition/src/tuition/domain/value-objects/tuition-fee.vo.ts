import { MAX_PG_BIGINT, POSITIVE_VND_AMOUNT_REGEX } from '@ibanking/contracts';
import { DomainInvariantViolation } from '../errors/domain-error';

/**
 * TuitionFee Value Object representing an immutable strictly positive tuition debt amount in VND.
 * Owned exclusively by the University Tuition bounded context.
 */
export class TuitionFee {
  private readonly _amount: bigint;

  private constructor(amount: bigint) {
    if (amount <= 0n) {
      throw new DomainInvariantViolation(
        `Tuition fee must be positive (> 0), received: ${amount.toString()}`,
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
      if (!Number.isSafeInteger(value)) {
        throw new DomainInvariantViolation(
          `Tuition fee must be a safe integer, received: ${value}`,
        );
      }
      return new TuitionFee(BigInt(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!POSITIVE_VND_AMOUNT_REGEX.test(trimmed)) {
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

  public toString(): string {
    return this._amount.toString();
  }

  public toJSON(): string {
    return this.toString();
  }
}
