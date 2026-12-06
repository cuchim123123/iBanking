import { describe, expect, it, vi } from 'vitest';
import type { ClearCustomerAccountsHandler } from '../../application/commands/clear-customer-accounts/clear-customer-accounts.handler';
import type { CreateCustomerAccountHandler } from '../../application/commands/create-customer-account/create-customer-account.handler';
import type { DeleteCustomerAccountHandler } from '../../application/commands/delete-customer-account/delete-customer-account.handler';
import type { UpdateCustomerAccountHandler } from '../../application/commands/update-customer-account/update-customer-account.handler';
import type { ListCustomerAccountsHandler } from '../../application/queries/list-customer-accounts/list-customer-accounts.handler';
import { CustomerAdminController } from './customer-admin.controller';

describe('CustomerAdminController', () => {
  const mockQueries: Partial<ListCustomerAccountsHandler> = {
    execute: vi.fn(async () => [
      {
        customerId: 'cust-1',
        accountId: 'acc-1',
        username: 'john.doe',
        fullName: 'John Doe',
        phone: '0901234567',
        email: 'john@example.com',
        postedBalanceVnd: '5000000',
        reservedVnd: '0',
        availableBalanceVnd: '5000000',
      },
    ]),
  };

  const mockCreate: Partial<CreateCustomerAccountHandler> = {
    execute: vi.fn(async (cmd) => {
      if (cmd.username === 'taken.user') {
        return { kind: 'username_taken' as const };
      }
      return {
        kind: 'created' as const,
        account: {
          customerId: 'cust-new',
          accountId: 'acc-new',
          username: cmd.username,
          fullName: cmd.fullName,
          phone: cmd.phone,
          email: cmd.email,
          postedBalanceVnd: '5000000',
          reservedVnd: '0',
          availableBalanceVnd: '5000000',
        },
      };
    }),
  };

  const mockUpdate: Partial<UpdateCustomerAccountHandler> = {
    execute: vi.fn(async (cmd) => {
      if (cmd.customerId === 'cust-missing') {
        return { kind: 'not_found' as const };
      }
      return {
        kind: 'updated' as const,
        account: {
          customerId: cmd.customerId,
          accountId: 'acc-1',
          username: 'john.doe',
          fullName: cmd.fullName ?? 'John Doe',
          phone: cmd.phone ?? '0901234567',
          email: cmd.email ?? 'john@example.com',
          postedBalanceVnd: '8000000',
          reservedVnd: '0',
          availableBalanceVnd: '8000000',
        },
      };
    }),
  };

  const mockDelete: Partial<DeleteCustomerAccountHandler> = {
    execute: vi.fn(async ({ customerId }) =>
      customerId === 'cust-missing' ? { kind: 'not_found' as const } : { kind: 'deleted' as const },
    ),
  };

  const mockClear: Partial<ClearCustomerAccountsHandler> = {
    execute: vi.fn(async () => ({ kind: 'deleted' as const, deletedCount: 5 })),
  };

  const controller = new CustomerAdminController(
    mockQueries as ListCustomerAccountsHandler,
    mockCreate as CreateCustomerAccountHandler,
    mockUpdate as UpdateCustomerAccountHandler,
    mockDelete as DeleteCustomerAccountHandler,
    mockClear as ClearCustomerAccountsHandler,
  );

  it('lists accounts', async () => {
    const result = await controller.listAccounts();
    expect(result.items.length).toBe(1);
    expect(result.items[0].username).toBe('john.doe');
  });

  it('creates account and handles conflict', async () => {
    const created = await controller.createAccount({
      username: 'new.user',
      password: 'password123',
      fullName: 'New User',
      phone: '0901234567',
      email: 'new@example.com',
    });
    expect(created.username).toBe('new.user');

    await expect(
      controller.createAccount({
        username: 'taken.user',
        password: 'password123',
        fullName: 'Taken User',
        phone: '0901234567',
        email: 'taken@example.com',
      }),
    ).rejects.toThrow();
  });

  it('updates account and handles 404', async () => {
    const updated = await controller.updateAccount('cust-1', {
      fullName: 'John Updated',
      postedBalanceVnd: '8000000',
    });
    expect(updated.fullName).toBe('John Updated');

    await expect(
      controller.updateAccount('cust-missing', {
        fullName: 'Nobody',
      }),
    ).rejects.toThrow();
  });

  it('deletes account and clears all accounts', async () => {
    const delResult = await controller.deleteAccount('cust-1');
    expect(delResult.success).toBe(true);

    const clearResult = await controller.clearAllAccounts();
    expect(clearResult.deletedCount).toBe(5);
  });
});
