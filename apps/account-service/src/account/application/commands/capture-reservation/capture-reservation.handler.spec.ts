import { describe, expect, it, vi } from 'vitest';
import { CaptureResult } from '@ibanking/contracts';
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
    account.reserve(2_000_000n);

    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });

    const accounts = createMockAccounts(account, reservation);

    const handler = new CaptureReservationHandler(mockUow, accounts, mockOperations, mockOutbox);

    const result = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(CaptureResult.SUCCESS);
    expect(result.capturedAmountVnd).toBe(2_000_000n);
    expect(account.postedBalanceVnd).toBe(3_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(reservation.status).toBe('CAPTURED');
    expect(accounts.updateReservation).toHaveBeenCalled();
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
    const reservation = FundReservation.create({
      id: 'pay-1',
      accountId: 'acc-1',
      amountVnd: 2_000_000n,
    });
    reservation.capture();

    const accounts = createMockAccounts(account, reservation);
    const handler = new CaptureReservationHandler(mockUow, accounts, mockOperations, mockOutbox);

    const result = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(CaptureResult.ALREADY_CAPTURED);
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
      mockUow,
      createMockAccounts(account, reservation),
      mockOperations,
      mockOutbox,
    );

    const mismatch = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 1_500_000n,
    });
    expect(mismatch.result).toBe(CaptureResult.AMOUNT_MISMATCH);

    const zero = await handler.execute({
      paymentId: 'pay-1',
      amountVnd: 0n,
    });
    expect(zero.result).toBe(CaptureResult.INVALID_AMOUNT);
  });

  it('returns RESERVATION_NOT_FOUND when reservation does not exist', async () => {
    const accounts = createMockAccounts(null, null);
    const handler = new CaptureReservationHandler(mockUow, accounts, mockOperations, mockOutbox);

    const result = await handler.execute({
      paymentId: 'pay-unknown',
      amountVnd: 2_000_000n,
    });

    expect(result.result).toBe(CaptureResult.RESERVATION_NOT_FOUND);
  });
});
