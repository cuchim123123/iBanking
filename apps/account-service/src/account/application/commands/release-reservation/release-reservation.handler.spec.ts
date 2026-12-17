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
import { ReleaseReservationHandler } from './release-reservation.handler';

describe('ReleaseReservationHandler', () => {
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

  it('releases active reservation and returns held funds to available balance', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const reservation = reserveAccountFunds(account, 2_000_000n, 'pay-1');

    const accounts = createMockAccounts(account, reservation);
    const handler = new ReleaseReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Tuition confirmation expired',
    });

    expect(result.result).toBe('SUCCESS');
    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(account.availableBalanceVnd).toBe(5_000_000n);
    expect(accounts.updateReservation).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'RELEASED' }),
      expect.anything(),
    );
    expect(accounts.updateReservation).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Tuition confirmation expired' }),
      expect.anything(),
    );
    expect(mockOperations.record).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('returns ALREADY_RELEASED if previously released (idempotent)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const reservation = releasedReservation(
      FundReservation.create({
        id: 'pay-1',
        accountId: 'acc-1',
        amountVnd: 2_000_000n,
      }),
      'Already cancelled',
    );

    const accounts = createMockAccounts(account, reservation);
    const handler = new ReleaseReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Already cancelled',
    });

    expect(result.result).toBe('ALREADY_RELEASED');
  });

  it('returns ALREADY_CAPTURED if reservation was captured (cannot release captured funds)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const reservation = capturedReservation(
      FundReservation.create({
        id: 'pay-1',
        accountId: 'acc-1',
        amountVnd: 2_000_000n,
      }),
    );

    const accounts = createMockAccounts(account, reservation);
    const handler = new ReleaseReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      reason: 'Should fail',
    });

    expect(result.result).toBe('ALREADY_CAPTURED');
  });
});
