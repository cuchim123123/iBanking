import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { TuitionFee } from './tuition-fee.vo';

describe('TuitionFee Value Object (University Domain)', () => {
  it('creates TuitionFee instances from bigint, number, and string', () => {
    const f1 = TuitionFee.from(12000000n);
    const f2 = TuitionFee.from(12000000);
    const f3 = TuitionFee.from('12000000');

    expect(f1.amount).toBe(12000000n);
    expect(f1.equals(f2)).toBe(true);
    expect(f2.equals(f3)).toBe(true);
    expect(f1.toString()).toBe('12000000');
  });

  it('rejects zero, negative numbers, unsafe integers, leading zeros, and invalid formats', () => {
    expect(() => TuitionFee.from(0n)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from(0)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from('0')).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from('0100')).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from(-500n)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from(10.5)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from(Number.MAX_SAFE_INTEGER + 1)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from('invalid')).toThrow(DomainInvariantViolation);
  });

  it('checks equality against other instances and strings', () => {
    const fee = TuitionFee.from('8500000');
    expect(fee.equals('8500000')).toBe(true);
    expect(fee.equals(TuitionFee.from(8500000n))).toBe(true);
    expect(fee.equals('9000000')).toBe(false);
  });

  it('accepts signed PostgreSQL BIGINT ceiling and rejects overflow amounts', () => {
    expect(TuitionFee.from('9223372036854775807').amount).toBe(9223372036854775807n);
    expect(() => TuitionFee.from(9223372036854775808n)).toThrow(DomainInvariantViolation);
    expect(() => TuitionFee.from('9223372036854775808')).toThrow(DomainInvariantViolation);
  });
});
