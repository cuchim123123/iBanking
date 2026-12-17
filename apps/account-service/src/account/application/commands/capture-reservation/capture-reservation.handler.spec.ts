import {
  reserveAccountFunds,
  capturedReservation,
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
import { CaptureReservationHandler } from './capture-reservation.handler';

describe('CaptureReservationHandler', () => {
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

  it('captures active reservation and debits account balances', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const reservation = reserveAccountFunds(account, 2_000_000n, 'pay-1');

    const accounts = createMockAccounts(account, reservation);

    const handler = new CaptureReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('SUCCESS');
    expect(result.capturedAmountVnd).toBe(2_000_000n);
    expect(account.postedBalanceVnd).toBe(3_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(accounts.updateReservation).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'CAPTURED' }),
      expect.anything(),
    );
    expect(mockOperations.record).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('returns ALREADY_CAPTURED if reservation was previously captured (idempotent)', async () => {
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
    const handler = new CaptureReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('ALREADY_CAPTURED');
    expect(result.capturedAmountVnd).toBe(2_000_000n);
    expect(accounts.update).not.toHaveBeenCalled();
  });

  it('returns AMOUNT_MISMATCH or INVALID_AMOUNT when capture amount differs or is zero (F-24 / C4)', async () => {
    const account = Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });
    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });

    const handler = new CaptureReservationHandler(
      accountSettlementFixture(
        mockUow,
        createMockAccounts(account, reservation),
        mockOperations,
        mockOutbox,
      ),
      settlementId,
      () => new Date(),
    );

    const mismatch = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 1_500_000n,
    });
    expect(mismatch.result).toBe('AMOUNT_MISMATCH');

    const zero = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 0n,
    });
    expect(zero.result).toBe('INVALID_AMOUNT');
  });

  it('returns RESERVATION_NOT_FOUND when reservation does not exist', async () => {
    const accounts = createMockAccounts(null, null);
    const handler = new CaptureReservationHandler(
      accountSettlementFixture(mockUow, accounts, mockOperations, mockOutbox),
      settlementId,
      () => new Date(),
    );

    const result = await handler.execute({
      paymentId: 'pay-unknown',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe('RESERVATION_NOT_FOUND');
  });
});
