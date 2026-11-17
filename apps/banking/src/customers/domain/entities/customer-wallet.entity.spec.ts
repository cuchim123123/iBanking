import { describe, expect, it } from 'vitest';
import {
  CustomerAccount,
  CustomerDomainViolation,
  CustomerIdentity,
  CustomerWallet,
} from './customer-wallet.entity';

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

  it('enforces INV-001 reserved balance floor and profile validity on CustomerAccount mutations', () => {
    const created = CustomerAccount.create({
      customerId: '8ac7c32e-5440-4fb9-afd3-e6b6f494186a',
      accountId: '4c6fec81-dc9d-4491-bdcf-0a88946a28c9',
      username: ' student_payer ',
      fullName: ' Student Payer ',
      phone: '0901234567',
      email: 'student@example.test',
      postedBalanceVnd: '2500000',
    });

    expect(created.toSummary()).toEqual({
      customerId: '8ac7c32e-5440-4fb9-afd3-e6b6f494186a',
      accountId: '4c6fec81-dc9d-4491-bdcf-0a88946a28c9',
      username: 'student_payer',
      fullName: 'Student Payer',
      phone: '0901234567',
      email: 'student@example.test',
      postedBalanceVnd: '2500000',
      reservedVnd: '0',
      availableBalanceVnd: '2500000',
    });

    const held = CustomerAccount.reconstitute({
      customerId: '8ac7c32e-5440-4fb9-afd3-e6b6f494186a',
      accountId: '4c6fec81-dc9d-4491-bdcf-0a88946a28c9',
      username: 'demo',
      fullName: 'Demo Payer',
      phone: '0000000000',
      email: 'payer@example.test',
      postedBalanceVnd: 1_000_000n,
      reservedVnd: 800_000n,
    });

    expect(() => held.setPostedBalance('799999')).toThrow(CustomerDomainViolation);
    held.setPostedBalance('1200000');
    held.updateProfile({ fullName: 'Updated Payer' });
    expect(held.toSummary()).toMatchObject({
      fullName: 'Updated Payer',
      postedBalanceVnd: '1200000',
      reservedVnd: '800000',
      availableBalanceVnd: '400000',
    });
  });
});
