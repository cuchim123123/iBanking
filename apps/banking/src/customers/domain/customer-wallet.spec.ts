import { describe, expect, it } from 'vitest';
import { CustomerDomainViolation, CustomerIdentity, CustomerWallet } from './customer-wallet';

describe('CustomerWallet & CustomerIdentity domain models', () => {
  it('computes exact bigint available balance while preserving PostgreSQL int64 limits', () => {
    const wallet = CustomerWallet.reconstitute({
      postedBalanceVnd: 1_000_000n,
      reservedVnd: 200_000n,
    });

    expect(wallet.availableBalanceVnd).toBe(800_000n);
    expect(wallet.canCover(800_000n)).toBe(true);
    expect(wallet.canCover(800_001n)).toBe(false);
    expect(wallet.toSnapshot()).toEqual({
      postedBalanceVnd: '1000000',
      availableBalanceVnd: '800000',
    });
  });

  it('rejects negative balances, reserved balance exceeding posted balance, or int64 overflow', () => {
    expect(() => CustomerWallet.reconstitute({ postedBalanceVnd: -1n, reservedVnd: 0n })).toThrow(
      CustomerDomainViolation,
    );
    expect(() =>
      CustomerWallet.reconstitute({ postedBalanceVnd: 500_000n, reservedVnd: 600_000n }),
    ).toThrow(CustomerDomainViolation);
    expect(() =>
      CustomerWallet.reconstitute({
        postedBalanceVnd: 9_223_372_036_854_775_808n,
        reservedVnd: 0n,
      }),
    ).toThrow(CustomerDomainViolation);
    expect(() =>
      CustomerWallet.reconstitute({ postedBalanceVnd: '0100', reservedVnd: '0' }),
    ).toThrow(CustomerDomainViolation);
  });

  it('validates and normalizes customer identity fields', () => {
    const identity = CustomerIdentity.reconstitute({
      fullName: ' Demo Payer ',
      phone: ' 0000000000 ',
      email: ' payer@example.test ',
    });
    expect(identity.toProfile()).toEqual({
      fullName: 'Demo Payer',
      phone: '0000000000',
      email: 'payer@example.test',
    });
    expect(() =>
      CustomerIdentity.reconstitute({ fullName: '  ', phone: '000', email: 'a@b.c' }),
    ).toThrow(CustomerDomainViolation);
    expect(() =>
      CustomerIdentity.reconstitute({ fullName: 'Demo', phone: '000', email: 'invalid-email' }),
    ).toThrow(CustomerDomainViolation);
  });
});
