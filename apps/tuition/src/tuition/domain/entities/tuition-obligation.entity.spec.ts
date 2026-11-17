import { describe, expect, it } from 'vitest';
import { DomainInvariantViolation } from '../errors/domain-error';
import { TuitionFee } from '../value-objects/tuition-fee.vo';
import { TuitionObligation } from './tuition-obligation.entity';

describe('TuitionObligation Aggregate Root', () => {
  const validProps = {
    id: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    studentId: '21120001',
    amount: '12000000',
    version: 'v1',
    status: 'OPEN' as const,
  };

  it('creates and reconstitutes an open obligation correctly', () => {
    const obligation = TuitionObligation.reconstitute(validProps);

    expect(obligation.id).toBe(validProps.id);
    expect(obligation.studentId.value).toBe('21120001');
    expect(obligation.amount.equals(TuitionFee.from(12000000n))).toBe(true);
    expect(obligation.amountVnd).toBe('12000000');
    expect(obligation.version).toBe('v1');
    expect(obligation.status).toBe('OPEN');
    expect(obligation.isPayable()).toBe(true);
  });

  it('rejects empty id or version or zero tuition fee with DomainInvariantViolation', () => {
    expect(() =>
      TuitionObligation.create({
        id: '',
        studentId: '21120001',
        amount: '1000',
        version: 'v1',
      }),
    ).toThrow(DomainInvariantViolation);

    expect(() =>
      TuitionObligation.create({
        id: '123',
        studentId: '21120001',
        amount: '1000',
        version: '   ',
      }),
    ).toThrow(DomainInvariantViolation);

    expect(() =>
      TuitionObligation.create({
        id: '123',
        studentId: '21120001',
        amount: '0',
        version: 'v1',
      }),
    ).toThrow(DomainInvariantViolation);
  });

  it('correctly matches version and amount', () => {
    const obligation = TuitionObligation.reconstitute(validProps);

    expect(obligation.matches('v1', TuitionFee.from('12000000'))).toBe(true);
    expect(obligation.matches('v1', '12000000')).toBe(true);

    // Mismatched version
    expect(obligation.matches('v2', '12000000')).toBe(false);

    // Mismatched amount
    expect(obligation.matches('v1', '15000000')).toBe(false);
  });

  it('transitions from OPEN to PAID when markPaid is called', () => {
    const obligation = TuitionObligation.reconstitute(validProps);
    expect(obligation.status).toBe('OPEN');

    obligation.markPaid();
    expect(obligation.status).toBe('PAID');
    expect(obligation.isPayable()).toBe(false);
  });

  it('throws DomainInvariantViolation when markPaid is called on an already paid obligation (INV-002)', () => {
    const obligation = TuitionObligation.reconstitute({
      ...validProps,
      status: 'PAID',
    });

    expect(() => obligation.markPaid()).toThrow(DomainInvariantViolation);
    expect(() => obligation.markPaid()).toThrow(/INV-002/);
  });

  it('revises open fee with version bump and blocks edits on PAID obligations', () => {
    const open = TuitionObligation.reconstitute({ ...validProps, version: '1' });
    expect(open.reviseFee('12000000')).toBe(false);
    expect(open.version).toBe('1');

    expect(open.reviseFee('15000000')).toBe(true);
    expect(open.amountVnd).toBe('15000000');
    expect(open.version).toBe('2');

    const vPrefixed = TuitionObligation.reconstitute({ ...validProps, version: 'v1' });
    expect(vPrefixed.reviseFee('15000000')).toBe(true);
    expect(vPrefixed.version).toBe('v2');

    const paid = TuitionObligation.reconstitute({ ...validProps, status: 'PAID' });
    expect(() => paid.reviseFee('900000')).toThrow(DomainInvariantViolation);
  });
});
