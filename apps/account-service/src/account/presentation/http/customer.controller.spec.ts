import { describe, expect, it, vi } from 'vitest';
import type { LoginHandler } from '../../application/commands/login/login.handler';
import type { CustomerQueries } from '../../application/queries/customer/customer.queries';
import { CustomerController } from './customer.controller';

describe('CustomerController', () => {
  const mockLogin: Partial<LoginHandler> = {
    execute: vi.fn(async (cmd) => {
      if (cmd.username === 'john.doe' && cmd.password === 'pass123') {
        return {
          accessToken: 'jwt-token-123',
          tokenType: 'Bearer' as const,
          expiresInSeconds: 3600,
        };
      }
      return null;
    }),
  };

  const mockQueries: Partial<CustomerQueries> = {
    profile: vi.fn(async (payerId) => {
      if (payerId === 'payer-1') {
        return {
          id: 'payer-1',
          username: 'john.doe',
          fullName: 'John Doe',
          email: 'john@example.com',
          phone: '0901234567',
        };
      }
      return null;
    }),
    balance: vi.fn(async (payerId) => {
      if (payerId === 'payer-1') {
        return {
          accountId: 'acc-1',
          postedBalanceVnd: '5000000',
          reservedVnd: '1000000',
          availableBalanceVnd: '4000000',
        };
      }
      return null;
    }),
  };

  const controller = new CustomerController(
    mockLogin as LoginHandler,
    mockQueries as CustomerQueries,
  );

  it('logs in successfully with valid credentials', async () => {
    const result = await controller.login({
      username: 'john.doe',
      password: 'pass123',
    });

    expect(result.accessToken).toBe('jwt-token-123');
  });

  it('throws 401 on invalid login credentials', async () => {
    await expect(
      controller.login({
        username: 'john.doe',
        password: 'wrong',
      }),
    ).rejects.toThrow();
  });

  it('returns profile for current user', async () => {
    const result = await controller.profile('payer-1');
    expect(result.fullName).toBe('John Doe');
  });

  it('returns balance for current user', async () => {
    const result = await controller.balance('payer-1');
    expect(result.availableBalanceVnd).toBe('4000000');
  });
});
