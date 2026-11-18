import { describe, expect, it } from 'vitest';
import { Discrepancy } from './discrepancy.entity';

describe('Discrepancy Entity', () => {
  it('creates a new active discrepancy with uuidv7 and false resolved status', () => {
    const discrepancy = Discrepancy.create({
      paymentId: 'pay-1234',
      discrepancyType: 'ACCOUNTING_LAG_ALERT',
      details: { lagSeconds: 65 },
    });

    expect(discrepancy.id).toBeDefined();
    expect(discrepancy.paymentId).toBe('pay-1234');
    expect(discrepancy.discrepancyType).toBe('ACCOUNTING_LAG_ALERT');
    expect(discrepancy.details).toEqual({ lagSeconds: 65 });
    expect(discrepancy.resolved).toBe(false);
    expect(discrepancy.detectedAt).toBeInstanceOf(Date);
  });

  it('rejects empty paymentId', () => {
    expect(() =>
      Discrepancy.create({
        paymentId: '',
        discrepancyType: 'ORPHAN_HOLD_ALERT',
        details: {},
      }),
    ).toThrow('paymentId is required');
  });

  it('resolves cleanly', () => {
    const discrepancy = Discrepancy.create({
      paymentId: 'pay-1234',
      discrepancyType: 'AMOUNT_MISMATCH',
      details: { expected: 100, actual: 200 },
    });
    expect(discrepancy.resolved).toBe(false);
    discrepancy.resolve();
    expect(discrepancy.resolved).toBe(true);
    // idempotent resolve
    discrepancy.resolve();
    expect(discrepancy.resolved).toBe(true);
  });

  it('reconstitutes from stored properties', () => {
    const now = new Date();
    const discrepancy = Discrepancy.reconstitute({
      id: 'disc-fixed',
      paymentId: 'pay-fixed',
      discrepancyType: 'UNRESOLVED_SETTLEMENT_MISMATCH',
      details: { note: 'test' },
      resolved: true,
      detectedAt: now,
    });
    expect(discrepancy.id).toBe('disc-fixed');
    expect(discrepancy.resolved).toBe(true);
  });
});
