import type { AccountUnitOfWorkPort, CustomerRepositoryPort } from '../../ports/account.ports';

export class DeleteCustomerAccountHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: CustomerRepositoryPort,
  ) {}

  async execute(customerId: string): Promise<{ kind: 'deleted' | 'not_found' }> {
    return this.uow.transaction(async (client) => {
      const deleted = await this.customers.delete(customerId, client);
      return deleted ? { kind: 'deleted' } : { kind: 'not_found' };
    });
  }
}
