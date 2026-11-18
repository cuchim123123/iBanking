import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { ReservationResult } from '@ibanking/contracts';
import { Account, FundReservation } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
} from '../../ports/account.ports';
import { ReserveFundsHandler } from './reserve-funds.handler';

describe('ReserveFundsHandler', () => {
  const mockUow: AccountUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work({} as unknown as PoolClient)),
    read: vi.fn(),
  };

  const createMockAccounts = (account: Account | null): AccountRepositoryPort => ({
    findById: vi.fn(async () => account),
    findByCustomerId: vi.fn(async () => account),
    findByIdForUpdate: vi.fn(async () => account),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  });

  const createMockReservations = (
    res: FundReservation | null = null,
  ): FundReservationRepositoryPort => ({
    findById: vi.fn(async () => res),
    findByIdForUpdate: vi.fn(async () => res),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  });

  const mockOperations: AccountOperationRepositoryPort = {
    record: vi.fn(async () => {}),
  };

  const mockOutbox: AccountOutboxPort = {
    append: vi.fn(async () => {}),
  };

  it('successfully reserves funds when balance is sufficient', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const accounts = createMockAccounts(account);
    const reservations = createMockReservations(null);

    const handler = new ReserveFundsHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.SUCCESS);
    expect(result.reservationId).toBe('pay-1');
    expect(result.resultingAvailableVnd).toBe(3_000_000n);
    expect(account.reservedVnd).toBe(2_000_000n);
    expect(reservations.save).toHaveBeenCalled();
    expect(mockOperations.record).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('returns ALREADY_RESERVED when payment was already reserved (idempotent)', async () => {
    const existing = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    account.reserve(2_000_000n);

    const accounts = createMockAccounts(account);
    const reservations = createMockReservations(existing);

    const handler = new ReserveFundsHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.ALREADY_RESERVED);
    expect(result.reservationId).toBe('pay-1');
    expect(result.resultingAvailableVnd).toBe(3_000_000n);
    expect(reservations.save).not.toHaveBeenCalled();
  });

  it('returns ACCOUNT_NOT_FOUND when account does not exist', async () => {
    const accounts = createMockAccounts(null);
    const reservations = createMockReservations(null);

    const handler = new ReserveFundsHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      accountId: 'acc-unknown',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.ACCOUNT_NOT_FOUND);
  });

  it('returns INSUFFICIENT_FUNDS when amount exceeds available balance (INV-001)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 1_000_000n,
    });
    const accounts = createMockAccounts(account);
    const reservations = createMockReservations(null);

    const handler = new ReserveFundsHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.INSUFFICIENT_FUNDS);
    expect(result.resultingAvailableVnd).toBe(1_000_000n);
    expect(account.reservedVnd).toBe(0n);
  });
});
