import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { ReleaseResult } from '@ibanking/contracts';
import { Account, FundReservation } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  FundReservationRepositoryPort,
} from '../../ports/account.ports';
import { ReleaseReservationHandler } from './release-reservation.handler';

describe('ReleaseReservationHandler', () => {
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

  it('releases active reservation and returns held funds to available balance', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    account.reserve(2_000_000n);

    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });

    const accounts = createMockAccounts(account);
    const reservations = createMockReservations(reservation);

    const handler = new ReleaseReservationHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Tuition confirmation expired',
    });

    expect(result.result).toBe(ReleaseResult.SUCCESS);
    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(account.availableBalanceVnd).toBe(5_000_000n);
    expect(reservation.status).toBe('RELEASED');
    expect(reservation.reason).toBe('Tuition confirmation expired');
    expect(reservations.update).toHaveBeenCalled();
    expect(mockOperations.record).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('returns ALREADY_RELEASED if previously released (idempotent)', async () => {
    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    reservation.release('Already cancelled');

    const accounts = createMockAccounts(null);
    const reservations = createMockReservations(reservation);

    const handler = new ReleaseReservationHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Duplicate call',
    });

    expect(result.result).toBe(ReleaseResult.ALREADY_RELEASED);
  });

  it('returns ALREADY_CAPTURED if reservation was captured (cannot release captured funds)', async () => {
    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    reservation.capture();

    const accounts = createMockAccounts(null);
    const reservations = createMockReservations(reservation);

    const handler = new ReleaseReservationHandler(
      mockUow,
      accounts,
      reservations,
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Should fail',
    });

    expect(result.result).toBe(ReleaseResult.ALREADY_CAPTURED);
  });
});
