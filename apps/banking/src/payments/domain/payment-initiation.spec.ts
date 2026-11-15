import { describe, expect, it } from 'vitest';
import { PaymentInitiation } from './payment-initiation';

describe('PaymentInitiation Domain Policy', () => {
  it('accepts matching terms version', () => {
    const initiation = new PaymentInitiation('invoice-1', 'v1');
    expect(initiation.acceptsTerms('v1')).toBe(true);
    expect(initiation.acceptsTerms('v2')).toBe(false);
  });

  it('evaluates affordability via integer VND comparison', () => {
    expect(PaymentInitiation.canAfford('1000000', '500000')).toBe(true);
    expect(PaymentInitiation.canAfford('500000', '500000')).toBe(true);
    expect(PaymentInitiation.canAfford('499999', '500000')).toBe(false);
  });

  it('evaluates issuance rate limits', () => {
    expect(PaymentInitiation.issuanceLimitReached(5, 5)).toBe(true);
    expect(PaymentInitiation.issuanceLimitReached(4, 5)).toBe(false);
  });

  it('validates tuition obligation status, student ownership and identity', () => {
    const initiation = new PaymentInitiation('inv-123', 'v1', 'STU001');
    expect(initiation.checkTuition(null)).toBe('INVOICE_NOT_FOUND');
    expect(
      initiation.checkTuition({
        studentId: 'STU001',
        obligationId: 'other-id',
        amountVnd: '500000',
        version: '1',
        status: 'OPEN',
      }),
    ).toBe('INVOICE_NOT_FOUND');
    expect(
      initiation.checkTuition({
        studentId: 'STU999',
        obligationId: 'inv-123',
        amountVnd: '500000',
        version: '1',
        status: 'OPEN',
      }),
    ).toBe('INVOICE_NOT_FOUND');
    expect(
      initiation.checkTuition({
        studentId: 'STU001',
        obligationId: 'inv-123',
        amountVnd: '500000',
        version: '1',
        status: 'PAID',
      }),
    ).toBe('INVOICE_ALREADY_PAID');
    expect(
      initiation.checkTuition({
        studentId: 'STU001',
        obligationId: 'inv-123',
        amountVnd: '500000',
        version: '1',
        status: 'OPEN',
      }),
    ).toBeNull();
  });
});
