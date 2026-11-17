import { describe, expect, it, vi } from 'vitest';
import { CustomerDomainViolation } from '../../../domain/customer-wallet';
import { CreateCustomerAccountCommand } from './create-customer-account.command';
import { CreateCustomerAccountHandler } from './create-customer-account.handler';

describe('CreateCustomerAccountHandler', () => {
  it('hashes password, creates payer aggregate, and returns summary when username is free', async () => {
    const createCustomerAccount = vi.fn().mockResolvedValue('created');
    const hashPassword = vi.fn().mockResolvedValue('scrypt$salt$hash');
    const handler = new CreateCustomerAccountHandler(
      {
        createCustomerAccount,
        updateCustomerAccount: vi.fn(),
        deleteCustomerAccount: vi.fn(),
        clearAllCustomerAccounts: vi.fn(),
      },
      { hashPassword },
    );

    const result = await handler.execute(
      new CreateCustomerAccountCommand({
        username: 'payer2',
        password: 'strong-password-1',
        fullName: 'Second Payer',
        phone: '0909998888',
        email: 'payer2@example.test',
        postedBalanceVnd: '5000000',
      }),
    );

    expect(hashPassword).toHaveBeenCalledWith('strong-password-1');
    expect(createCustomerAccount).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('created');
    if (result.kind === 'created') {
      expect(result.account.username).toBe('payer2');
      expect(result.account.postedBalanceVnd).toBe('5000000');
      expect(result.account.availableBalanceVnd).toBe('5000000');
    }
  });

  it('returns username_taken conflict when repository reports duplicate username', async () => {
    const handler = new CreateCustomerAccountHandler(
      {
        createCustomerAccount: vi.fn().mockResolvedValue('username_taken'),
        updateCustomerAccount: vi.fn(),
        deleteCustomerAccount: vi.fn(),
        clearAllCustomerAccounts: vi.fn(),
      },
      { hashPassword: vi.fn().mockResolvedValue('scrypt$salt$hash') },
    );

    const result = await handler.execute(
      new CreateCustomerAccountCommand({
        username: 'demo',
        password: 'strong-password-1',
        fullName: 'Duplicate User',
        phone: '0909998888',
        email: 'dup@example.test',
      }),
    );
    expect(result).toEqual({ kind: 'username_taken' });
  });

  it('rejects invalid domain fields before hashing or persisting', async () => {
    const hashPassword = vi.fn();
    const handler = new CreateCustomerAccountHandler(
      {
        createCustomerAccount: vi.fn(),
        updateCustomerAccount: vi.fn(),
        deleteCustomerAccount: vi.fn(),
        clearAllCustomerAccounts: vi.fn(),
      },
      { hashPassword },
    );

    await expect(
      handler.execute(
        new CreateCustomerAccountCommand({
          username: 'bad user',
          password: 'strong-password-1',
          fullName: 'Bad',
          phone: '000',
          email: 'bad@example.test',
        }),
      ),
    ).rejects.toBeInstanceOf(CustomerDomainViolation);
    expect(hashPassword).not.toHaveBeenCalled();
  });
});
