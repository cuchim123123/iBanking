import {
  reserveAccountFunds,
  capturedReservation,
  releasedReservation,
} from '../../../../../../../tests/support/fund-reservation-fixture';
import { randomUUID as settlementId } from 'node:crypto';
import { accountSettlementFixture } from '../../../../../../../tests/support/account-settlement-fixture';
import { describe, expect, it, vi } from 'vitest';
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

    const handler = new ReserveFundsHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('SUCCESS');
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
    reserveAccountFunds(account, 2_000_000n);

    const accounts = createMockAccounts(account, existing);

    const handler = new ReserveFundsHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('ALREADY_RESERVED');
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

    const released = releasedReservation(
      FundReservation.create({
        id: 'pay-1',
        accountId: 'acc-1',
        amountVnd: 2_000_000n,
      }),
      'Timeout',
    );

    const releasedHandler = new ReserveFundsHandler(
      accountSettlementFixture(
        mockUow,
        createMockAccounts(account, released),
        mockOperations,
        mockOutbox,
      ),
      settlementId,
      () => new Date(),
    );
    const relRes = await releasedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });
    expect(relRes.result).toBe('ALREADY_RELEASED');

    const captured = capturedReservation(
      FundReservation.create({
        id: 'pay-1',
        accountId: 'acc-1',
        amountVnd: 2_000_000n,
      }),
    );

    const capturedHandler = new ReserveFundsHandler(
      accountSettlementFixture(
        mockUow,
        createMockAccounts(account, captured),
        mockOperations,
        mockOutbox,
      ),
      settlementId,
      () => new Date(),
    );
    const capRes = await capturedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });
    expect(capRes.result).toBe('ALREADY_CAPTURED');

    const conflictRes = await capturedHandler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 9_000_000n,
    });
    expect(conflictRes.result).toBe('CONFLICT');
  });

  it('returns INVALID_AMOUNT when amountVnd is zero', async () => {
    const handler = new ReserveFundsHandler(
      accountSettlementFixture(mockUow, createMockAccounts(null), mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 0n,
    });
    expect(result.result).toBe('INVALID_AMOUNT');
  });

  it('returns ACCOUNT_NOT_FOUND when account does not exist', async () => {
    const accounts = createMockAccounts(null);
    const handler = new ReserveFundsHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      accountId: 'acc-unknown',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('ACCOUNT_NOT_FOUND');
  });

  it('returns INSUFFICIENT_FUNDS when amount exceeds available balance (INV-001)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 1_000_000n,
    });
    const accounts = createMockAccounts(account);

    const handler = new ReserveFundsHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      accountId: 'acc-1',
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('INSUFFICIENT_FUNDS');
    expect(result.resultingAvailableVnd).toBe(1_000_000n);
    expect(account.reservedVnd).toBe(0n);
  });
});
