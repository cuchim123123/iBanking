import { describe, expect, it, vi } from 'vitest';
import { Customer, CustomerDomainViolation } from '../../../domain';
import type {
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  CustomerRepositoryPort,
  PasswordHasherPort,
} from '../../ports/account.ports';
import { CreateCustomerAccountHandler } from './create-customer-account.handler';

describe('CreateCustomerAccountHandler', () => {
  const mockUow: AccountUnitOfWorkPort = {
    transaction: vi.fn(async (work) => work({})),
  };

  const existingCustomer = Customer.create({
    id: 'cust-existing',
    username: 'existing.user',
    passwordHash: 'hash',
    fullName: 'Existing',
    phone: '0901234567',
    email: 'existing@example.com',
  });

  const mockCustomers: CustomerRepositoryPort = {
    findById: vi.fn(async () => null),
    findByIdForUpdate: vi.fn(async () => null),
    findByUsername: vi.fn(async (u) => (u === 'existing.user' ? existingCustomer : null)),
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

  const mockHasher: PasswordHasherPort = {
    hashPassword: vi.fn(async () => 'scrypt$hashedpass'),
    verifyPassword: vi.fn(async () => true),
  };

  const mockOutbox: AccountOutboxPort = {
    append: vi.fn(async () => {}),
  };

  it('creates new customer account and outbox event when username is available', async () => {
    const handler = new CreateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockHasher,
      mockOutbox,
    );

    const result = await handler.execute({
      username: 'new.user',
      password: 'MyPassword123!',
      fullName: 'New User',
      phone: '0909999999',
      email: 'new@example.com',
      postedBalanceVnd: 5_000_000n,
    });

    expect(result.kind).toBe('created');
    if (result.kind === 'created') {
      expect(result.account.username).toBe('new.user');
      expect(result.account.postedBalanceVnd).toBe('5000000');
      expect(result.account.availableBalanceVnd).toBe('5000000');
    }
    expect(mockCustomers.save).toHaveBeenCalled();
    expect(mockAccounts.save).toHaveBeenCalled();
    expect(mockOutbox.append).toHaveBeenCalled();
  });

  it('returns username_taken when username already exists', async () => {
    const handler = new CreateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockHasher,
      mockOutbox,
    );

    const result = await handler.execute({
      username: 'existing.user',
      password: 'MyPassword123!',
      fullName: 'New User',
      phone: '0909999999',
      email: 'new@example.com',
    });

    expect(result.kind).toBe('username_taken');
    expect(mockCustomers.save).not.toHaveBeenCalled();
  });

  it('rejects account creation when neither password nor passwordHash is provided', async () => {
    const handler = new CreateCustomerAccountHandler(
      mockUow,
      mockCustomers,
      mockAccounts,
      mockHasher,
      mockOutbox,
    );

    await expect(
      handler.execute({
        username: 'nopass.user',
        fullName: 'No Pass',
        phone: '0909999999',
        email: 'nopass@example.com',
      }),
    ).rejects.toThrow(CustomerDomainViolation);
  });
});
