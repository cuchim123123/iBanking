import { reserveAccountFunds } from '../../../../../tests/support/fund-reservation-fixture';
import { Money } from './value-objects/money.vo';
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

    reserveAccountFunds(account, 2_000_000n);
    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(2_000_000n);
    expect(account.availableBalanceVnd).toBe(3_000_000n);

    expect(
      account.reserveForPayment({
        paymentId: 'pay-2',
        amount: Money.positive(3_500_000n, 'amountVnd'),
        existingReservation: null,
        operationId: 'reserve-2',
      }),
    ).toEqual({ kind: 'INSUFFICIENT_FUNDS', availableBalanceVnd: 3_000_000n });
  });

  it('captures reserved funds, reducing both posted and reserved balances', () => {
    const account = Account.create({
      id: '11111111-1111-4111-8111-111111111111',
      customerId: '22222222-2222-4222-8222-222222222222',
      accountNumber: 'ACC-001',
      postedBalanceVnd: 5_000_000n,
    });

    const reservation = reserveAccountFunds(account, 2_000_000n);
    const result = account.captureForPayment({
      reservation,
      requestedAmount: reservation.amount,
      operationId: 'capture-1',
    });
    expect(result.kind).toBe('CAPTURED');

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

    const reservation = reserveAccountFunds(account, 2_000_000n);
    const result = account.releaseForPayment({
      reservation,
      reason: 'University rejection',
      operationId: 'release-1',
    });
    expect(result.kind).toBe('RELEASED');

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

    reserveAccountFunds(account, 3_000_000n);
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

    const result = res.tryCapture(res.amount);
    expect(result.kind).toBe('CAPTURED');
    if (result.kind !== 'CAPTURED') throw new Error('Expected captured reservation');
    expect(res.status).toBe('ACTIVE');
    expect(result.reservation.status).toBe('CAPTURED');
    expect(result.reservation.resolvedAt).toBeInstanceOf(Date);
    expect(result.reservation.tryCapture(res.amount).kind).toBe('ALREADY_CAPTURED');
    expect(result.reservation.tryRelease('reason').kind).toBe('ALREADY_CAPTURED');
  });

  it('transitions from ACTIVE to RELEASED with reason', () => {
    const res = FundReservation.create({
      id: '33333333-3333-4333-8333-333333333333',
      accountId: '11111111-1111-4111-8111-111111111111',
      amountVnd: 1_500_000n,
    });

    const result = res.tryRelease('University rejection');
    expect(result.kind).toBe('RELEASED');
    if (result.kind !== 'RELEASED') throw new Error('Expected released reservation');
    expect(res.status).toBe('ACTIVE');
    expect(result.reservation.status).toBe('RELEASED');
    expect(result.reservation.reason).toBe('University rejection');
    expect(result.reservation.resolvedAt).toBeInstanceOf(Date);
    expect(() => result.reservation.tryRelease('Different reason')).toThrow(
      'Release reason differs',
    );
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
