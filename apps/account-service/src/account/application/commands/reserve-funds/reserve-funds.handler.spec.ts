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
    transaction: vi.fn(async (work) => work({})),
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

  it('returns ALREADY_RESERVED when payment was already ACTIVE with matching accountId and amountVnd', async () => {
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

  it('returns ALREADY_RELEASED, ALREADY_CAPTURED, or CONFLICT instead of false ALREADY_RESERVED (F-09 / C3)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });

    const released = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    released.release('Timeout');

    const releasedHandler = new ReserveFundsHandler(
      mockUow,
      createMockAccounts(account),
      createMockReservations(released),
      mockOperations,
      mockOutbox,
    );
    const relRes = await releasedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });
    expect(relRes.result).toBe(ReservationResult.ALREADY_RELEASED);

    const captured = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    captured.capture();

    const capturedHandler = new ReserveFundsHandler(
      mockUow,
      createMockAccounts(account),
      createMockReservations(captured),
      mockOperations,
      mockOutbox,
    );
    const capRes = await capturedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });
    expect(capRes.result).toBe(ReservationResult.ALREADY_CAPTURED);

    const conflictRes = await capturedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 9_000_000n,
    });
    expect(conflictRes.result).toBe(ReservationResult.CONFLICT);
  });

  it('returns INVALID_AMOUNT when amountVnd is zero', async () => {
    const handler = new ReserveFundsHandler(
      mockUow,
      createMockAccounts(null),
      createMockReservations(null),
      mockOperations,
      mockOutbox,
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 0n,
    });
    expect(result.result).toBe(ReservationResult.INVALID_AMOUNT);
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
