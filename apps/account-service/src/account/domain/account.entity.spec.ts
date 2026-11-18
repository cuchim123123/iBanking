import { describe, expect, it } from 'vitest';
import { Account } from './account.entity';
import { Customer, CustomerDomainViolation } from './customer.entity';
import { FundReservation } from './fund-reservation.entity';

describe('Account Entity & Invariant INV-001', () => {
  it('creates and calculates available balance correctly', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(account.availableBalanceVnd).toBe(5_000_000n);
    expect(account.canCover(4_000_000n)).toBe(true);
    expect(account.canCover(6_000_000n)).toBe(false);
  });

  it('reserves funds and reduces available balance', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    account.reserve(2_000_000n);
    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(2_000_000n);
    expect(account.availableBalanceVnd).toBe(3_000_000n);

    expect(() => account.reserve(3_500_000n)).toThrow(CustomerDomainViolation);
  });

  it('captures reserved funds, reducing both posted and reserved balances', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    account.reserve(2_000_000n);
    account.capture(2_000_000n);

    expect(account.postedBalanceVnd).toBe(3_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(account.availableBalanceVnd).toBe(3_000_000n);
  });

  it('releases reserved funds, returning available balance without debiting posted balance', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    account.reserve(2_000_000n);
    account.release(2_000_000n);

    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(account.availableBalanceVnd).toBe(5_000_000n);
  });

  it('rejects setting posted balance lower than active reservations (INV-001)', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    account.reserve(3_000_000n);
    expect(() => account.setPostedBalance(2_000_000n)).toThrow(CustomerDomainViolation);
    expect(() => account.setPostedBalance(-100n)).toThrow(CustomerDomainViolation);

    account.setPostedBalance(4_000_000n);
    expect(account.postedBalanceVnd).toBe(4_000_000n);
    expect(account.availableBalanceVnd).toBe(1_000_000n);
  });
});

describe('FundReservation Entity', () => {
  it('transitions from ACTIVE to CAPTURED and rejects duplicate transitions', () => {
    const res = FundReservation.create({
      id: '33333333-3333-4333-8333-333333333333',
      accountId: '11111111-1111-4111-8111-111111111111',
      amountVnd: 1_500_000n,
      ttlSeconds: 900,
    });

    expect(res.status).toBe('ACTIVE');
    expect(res.isExpired()).toBe(false);

    res.capture();
    expect(res.status).toBe('CAPTURED');
    expect(res.resolvedAt).toBeInstanceOf(Date);

    expect(() => res.capture()).toThrow(CustomerDomainViolation);
    expect(() => res.release('reason')).toThrow(CustomerDomainViolation);
  });

  it('transitions from ACTIVE to RELEASED with reason', () => {
    const res = FundReservation.create({
      id: '33333333-3333-4333-8333-333333333333',
      accountId: '11111111-1111-4111-8111-111111111111',
      amountVnd: 1_500_000n,
    });

    res.release('Payment timed out');
    expect(res.status).toBe('RELEASED');
    expect(res.reason).toBe('Payment timed out');
    expect(res.resolvedAt).toBeInstanceOf(Date);
  });
});

describe('Customer Entity', () => {
  it('validates email and allows profile updates', () => {
    const customer = Customer.create({
      id: '22222222-2222-4222-8222-222222222222',
      username: 'john.doe',
      passwordHash: 'hash123',
      fullName: 'John Doe',
      phone: '0901234567',
      email: 'john@example.com',
    });

    expect(customer.username).toBe('john.doe');
    expect(customer.email).toBe('john@example.com');

    customer.updateProfile({ phone: '0987654321' });
    expect(customer.phone).toBe('0987654321');
    expect(customer.email).toBe('john@example.com');

    expect(() => customer.updateProfile({ email: 'invalid-email' })).toThrow(
      CustomerDomainViolation,
    );
  });
});
