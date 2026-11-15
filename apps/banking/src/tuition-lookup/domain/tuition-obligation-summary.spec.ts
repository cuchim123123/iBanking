import { describe, expect, it } from 'vitest';
import {
  StudentLookupId,
  TuitionLookupDomainViolation,
  TuitionObligationSummary,
} from './tuition-obligation-summary';

describe('TuitionLookup domain value objects', () => {
  it('validates student IDs and rejects blanks or embedded whitespace', () => {
    expect(StudentLookupId.from(' DEMO001 ').value).toBe('DEMO001');
    expect(() => StudentLookupId.from('   ')).toThrow(TuitionLookupDomainViolation);
    expect(() => StudentLookupId.from('DEMO 001')).toThrow(TuitionLookupDomainViolation);
  });

  it('maps canonical University OPEN/PAID states and preserves large int64 amounts', () => {
    const open = TuitionObligationSummary.reconstitute({
      studentId: 'DEMO001',
      fullName: 'Demo Student',
      obligationId: 'inv-1',
      amountVnd: '9007199254740993',
      status: 'OPEN',
    });
    expect(open.isPayable()).toBe(true);
    expect(open.toView()).toEqual({
      student: { studentId: 'DEMO001', fullName: 'Demo Student' },
      invoice: { invoiceId: 'inv-1', amountVnd: '9007199254740993', status: 'UNPAID' },
    });

    const paid = TuitionObligationSummary.reconstitute({
      studentId: 'DEMO001',
      fullName: 'Demo Student',
      obligationId: 'inv-1',
      amountVnd: '800000',
      status: 'PAID',
    });
    expect(paid.isPayable()).toBe(false);
    expect(paid.toView().invoice.status).toBe('PAID');
  });

  it('rejects non-positive or overflowing tuition amounts', () => {
    expect(() =>
      TuitionObligationSummary.reconstitute({
        studentId: 'DEMO001',
        fullName: 'Demo Student',
        obligationId: 'inv-1',
        amountVnd: '0',
        status: 'OPEN',
      }),
    ).toThrow(TuitionLookupDomainViolation);
    expect(() =>
      TuitionObligationSummary.reconstitute({
        studentId: 'DEMO001',
        fullName: 'Demo Student',
        obligationId: 'inv-1',
        amountVnd: '9223372036854775808',
        status: 'OPEN',
      }),
    ).toThrow(TuitionLookupDomainViolation);
  });
});
