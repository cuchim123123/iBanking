import { describe, expect, it, vi } from 'vitest';
import { ReservationResult } from '@ibanking/contracts';
import { Account, FundReservation } from '../../../domain';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountReservationPort,
  AccountUnitOfWorkPort,
} from '../../ports/account.ports';
import { ReserveFundsHandler } from './reserve-funds.handler';

describe('ReserveFundsHandler', () => {
  const mockUow: AccountUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work({})),
  };

  const createMockAccounts = (
    account: Account | null,
    reservation: FundReservation | null = null,
  ): AccountReservationPort => ({
    findByCustomerId: vi.fn(async () => account),
    findByIdForUpdate: vi.fn(async () => account),
    findByCustomerIdForUpdate: vi.fn(async () => account),
    findByIdWithReservationForUpdate: vi.fn(async () => ({ account, reservation })),
    findByReservationIdForUpdate: vi.fn(async () =>
      account && reservation ? { account, reservation } : null,
    ),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
    updatePostedBalance: vi.fn(async () => true),
    saveReservation: vi.fn(async () => true),
    updateReservation: vi.fn(async () => {}),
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

    const handler = new ReserveFundsHandler(mockUow, accounts, mockOperations, mockOutbox);

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.SUCCESS);
    expect(result.reservationId).toBe('pay-1');
    expect(result.resultingAvailableVnd).toBe(3_000_000n);
    expect(account.reservedVnd).toBe(2_000_000n);
    expect(accounts.saveReservation).toHaveBeenCalled();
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

    const accounts = createMockAccounts(account, existing);

    const handler = new ReserveFundsHandler(mockUow, accounts, mockOperations, mockOutbox);

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(ReservationResult.ALREADY_RESERVED);
    expect(result.reservationId).toBe('pay-1');
    expect(result.resultingAvailableVnd).toBe(3_000_000n);
    expect(accounts.saveReservation).not.toHaveBeenCalled();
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
      createMockAccounts(account, released),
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
      createMockAccounts(account, captured),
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
    const handler = new ReserveFundsHandler(mockUow, accounts, mockOperations, mockOutbox);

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

    const handler = new ReserveFundsHandler(mockUow, accounts, mockOperations, mockOutbox);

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
