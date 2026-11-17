import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { Money } from './money.vo';

describe('Money Value Object (Banking Domain)', () => {
  it('creates Money instances from bigint, integer number, and string', () => {
    const m1 = Money.from(500000n);
    const m2 = Money.from(500000);
    const m3 = Money.from('500000');

    expect(m1.amount).toBe(500000n);
    expect(m1.equals(m2)).toBe(true);
    expect(m2.equals(m3)).toBe(true);
    expect(m1.toString()).toBe('500000');
  });

  it('rejects negative amounts, non-integers, unsafe integers, and invalid strings', () => {
    expect(() => Money.from(-100n)).toThrow(DomainInvariantViolation);
    expect(() => Money.from(10.5)).toThrow(DomainInvariantViolation);
    expect(() => Money.from(Number.MAX_SAFE_INTEGER + 1)).toThrow(DomainInvariantViolation);
    expect(() => Money.from('abc')).toThrow(DomainInvariantViolation);
    expect(() => Money.from('-500')).toThrow(DomainInvariantViolation);
    expect(() => Money.from('0100')).toThrow(DomainInvariantViolation);
    expect(() => Money.from('9223372036854775808')).toThrow(DomainInvariantViolation);
    expect(() => Money.from('9223372036854775807').add(Money.from(1))).toThrow(
      DomainInvariantViolation,
    );
  });

  it('performs immutable addition correctly', () => {
    const a = Money.from('200000');
    const b = Money.from('300000');
    const c = a.add(b);

    expect(c.amount).toBe(500000n);
    expect(a.amount).toBe(200000n); // Immutability
    expect(b.amount).toBe(300000n);
  });

  it('performs subtraction and prevents negative balances', () => {
    const high = Money.from('500000');
    const low = Money.from('200000');

    const result = high.subtract(low);
    expect(result.amount).toBe(300000n);

    // Violates non-negative balance invariant
    expect(() => low.subtract(high)).toThrow(DomainInvariantViolation);
  });

  it('correctly checks affordability', () => {
    const wallet = Money.from('1000000');
    const tuition = Money.from('800000');
    const expensive = Money.from('2000000');

    expect(wallet.canAfford(tuition)).toBe(true);
    expect(wallet.canAfford(expensive)).toBe(false);
  });

  it('supports zero representation and equality', () => {
    const zero = Money.zero();
    expect(zero.isZero()).toBe(true);
    expect(zero.equals(Money.from('0'))).toBe(true);
  });
});
