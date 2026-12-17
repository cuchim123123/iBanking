import { reserveAccountFunds } from '../../../../../../../tests/support/fund-reservation-fixture';
import { describe, expect, it, vi } from 'vitest';
import { Account, Customer, CustomerDomainViolation } from '../../../domain';
import type {
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  CustomerRepositoryPort,
} from '../../ports/account.ports';
import { UpdateCustomerAccountHandler } from './update-customer-account.handler';

describe('UpdateCustomerAccountHandler', () => {
  const mockUow: AccountUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work({})),
  };

  const createCustomer = () =>
    Customer.create({
      id: 'cust-1',
      username: 'john.doe',
      passwordHash: 'hash',
      fullName: 'John Doe',
      phone: '0901234567',
      email: 'john@example.com',
    });

  const createAccount = () =>
    Account.create({
      id: 'acc-1',
      customerId: 'cust-1',
      accountNumber: 'ACC-100',
      postedBalanceVnd: 5_000_000n,
    });

  const mockOutbox: AccountOutboxPort = {
    append: vi.fn(async () => {}),
  };

  it('rejects a balance edit before opening a transaction by default', async () => {
    const transaction = vi.fn();
    const customers: CustomerRepositoryPort = {
      findById: vi.fn(),
      findByIdForUpdate: vi.fn(),
      findByUsername: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
    };
    const accounts: AccountRepositoryPort = {
      findByCustomerId: vi.fn(),
      findByIdForUpdate: vi.fn(),
      findByCustomerIdForUpdate: vi.fn(),
      save: vi.fn(),
      update: vi.fn(),
      updatePostedBalance: vi.fn(),
    };
    const handler = new UpdateCustomerAccountHandler(
      { transaction },
      customers,
      accounts,
      mockOutbox,
    );

    await expect(handler.execute({ customerId: 'cust-1', postedBalanceVnd: 0n })).resolves.toEqual({
      kind: 'fixture_only',
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('updates customer profile and posted balance successfully', async () => {
    const customer = createCustomer();
    const account = createAccount();

    const mockCustomers: CustomerRepositoryPort = {
      findById: vi.fn(async () => customer),
      findByIdForUpdate: vi.fn(async () => customer),
      findByUsername: vi.fn(async () => customer),
      save: vi.fn(async () => true),
      update: vi.fn(async () => {}),
      delete: vi.fn(async () => true),
      deleteAll: vi.fn(async () => 1),
    };

    const mockAccounts: AccountRepositoryPort = {
      findByCustomerId: vi.fn(async () => account),
      findByIdForUpdate: vi.fn(async () => account),
      findByCustomerIdForUpdate: vi.fn(async () => account),
      save: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      updatePostedBalance: vi.fn(async () => true),
    };

    const handler = new UpdateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockOutbox,
      undefined,
      true,
    );

    const result = await handler.execute({
      customerId: 'cust-1',
      fullName: 'John Updated',
      postedBalanceVnd: 8_000_000n,
    });

    expect(result.kind).toBe('updated');
    if (result.kind === 'updated') {
      expect(result.account.fullName).toBe('John Updated');
      expect(result.account.postedBalanceVnd).toBe('8000000');
    }
    expect(mockCustomers.findByIdForUpdate).toHaveBeenCalled();
    expect(mockAccounts.findByCustomerIdForUpdate).toHaveBeenCalled();
    expect(mockCustomers.update).toHaveBeenCalled();
    expect(mockAccounts.updatePostedBalance).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalledTimes(2);
  });

  it('fails to reduce posted balance below active reserved funds (INV-001)', async () => {
    const customer = createCustomer();
    const account = createAccount();
    reserveAccountFunds(account, 3_000_000n);

    const mockCustomers: CustomerRepositoryPort = {
      findById: vi.fn(async () => customer),
      findByIdForUpdate: vi.fn(async () => customer),
      findByUsername: vi.fn(async () => customer),
      save: vi.fn(async () => true),
      update: vi.fn(async () => {}),
      delete: vi.fn(async () => true),
      deleteAll: vi.fn(async () => 1),
    };

    const mockAccounts: AccountRepositoryPort = {
      findByCustomerId: vi.fn(async () => account),
      findByIdForUpdate: vi.fn(async () => account),
      findByCustomerIdForUpdate: vi.fn(async () => account),
      save: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      updatePostedBalance: vi.fn(async () => true),
    };

    const handler = new UpdateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockOutbox,
      undefined,
      true,
    );

    await expect(
      handler.execute({
        customerId: 'cust-1',
        postedBalanceVnd: 2_000_000n,
      }),
    ).rejects.toThrow(CustomerDomainViolation);
  });

  it('returns not_found when customer does not exist', async () => {
    const mockCustomers: CustomerRepositoryPort = {
      findById: vi.fn(async () => null),
      findByIdForUpdate: vi.fn(async () => null),
      findByUsername: vi.fn(async () => null),
      save: vi.fn(async () => true),
      update: vi.fn(async () => {}),
      delete: vi.fn(async () => true),
      deleteAll: vi.fn(async () => 1),
    };

    const mockAccounts: AccountRepositoryPort = {
      findByCustomerId: vi.fn(async () => null),
      findByIdForUpdate: vi.fn(async () => null),
      findByCustomerIdForUpdate: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      updatePostedBalance: vi.fn(async () => true),
    };

    const handler = new UpdateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockOutbox,
      undefined,
      true,
    );

    const result = await handler.execute({
      customerId: 'cust-unknown',
      fullName: 'Nobody',
    });

    expect(result.kind).toBe('not_found');
  });
});
