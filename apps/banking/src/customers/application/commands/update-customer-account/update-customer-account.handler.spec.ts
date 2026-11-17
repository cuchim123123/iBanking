import { describe, expect, it, vi } from 'vitest';
import { CustomerAccount, CustomerDomainViolation } from '../../../domain/customer-wallet';
import { UpdateCustomerAccountCommand } from './update-customer-account.command';
import { UpdateCustomerAccountHandler } from './update-customer-account.handler';

describe('UpdateCustomerAccountHandler', () => {
  it('delegates profile and balance updates to CustomerAccount under UoW lock', async () => {
    const aggregate = CustomerAccount.reconstitute({
      customerId: '8ac7c32e-5440-4fb9-afd3-e6b6f494186a',
      accountId: '4c6fec81-dc9d-4491-bdcf-0a88946a28c9',
      username: 'demo',
      fullName: 'Demo Payer',
      phone: '0000000000',
      email: 'payer@example.test',
      postedBalanceVnd: 1_000_000n,
      reservedVnd: 800_000n,
    });

    const handler = new UpdateCustomerAccountHandler({
      createCustomerAccount: vi.fn(),
      updateCustomerAccount: async (_id, mutate) => {
        mutate(aggregate);
        return aggregate.toSummary();
      },
      deleteCustomerAccount: vi.fn(),
      clearAllCustomerAccounts: vi.fn(),
    });

    const result = await handler.execute(
      new UpdateCustomerAccountCommand({
        customerId: aggregate.customerId,
        fullName: 'Demo Payer Updated',
        postedBalanceVnd: '2000000',
      }),
    );

    expect(result.kind).toBe('updated');
    if (result.kind === 'updated') {
      expect(result.account.postedBalanceVnd).toBe('2000000');
      expect(result.account.availableBalanceVnd).toBe('1200000');
    }
  });

  it('rejects setting posted balance below reserved hold amount', async () => {
    const aggregate = CustomerAccount.reconstitute({
      customerId: '8ac7c32e-5440-4fb9-afd3-e6b6f494186a',
      accountId: '4c6fec81-dc9d-4491-bdcf-0a88946a28c9',
      username: 'demo',
      fullName: 'Demo Payer',
      phone: '0000000000',
      email: 'payer@example.test',
      postedBalanceVnd: 1_000_000n,
      reservedVnd: 800_000n,
    });

    const handler = new UpdateCustomerAccountHandler({
      createCustomerAccount: vi.fn(),
      updateCustomerAccount: async (_id, mutate) => {
        mutate(aggregate);
        return aggregate.toSummary();
      },
      deleteCustomerAccount: vi.fn(),
      clearAllCustomerAccounts: vi.fn(),
    });

    await expect(
      handler.execute(
        new UpdateCustomerAccountCommand({
          customerId: aggregate.customerId,
          postedBalanceVnd: '700000',
        }),
      ),
    ).rejects.toBeInstanceOf(CustomerDomainViolation);
  });

  it('returns not_found when account does not exist', async () => {
    const handler = new UpdateCustomerAccountHandler({
      createCustomerAccount: vi.fn(),
      updateCustomerAccount: vi.fn().mockResolvedValue(null),
      deleteCustomerAccount: vi.fn(),
      clearAllCustomerAccounts: vi.fn(),
    });

    const result = await handler.execute(
      new UpdateCustomerAccountCommand({
        customerId: '00000000-0000-4000-8000-000000000000',
        postedBalanceVnd: '500000',
      }),
    );

    expect(result).toEqual({ kind: 'not_found' });
  });
});
