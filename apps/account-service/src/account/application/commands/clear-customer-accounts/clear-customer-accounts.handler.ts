import type { AccountUnitOfWorkPort, CustomerRepositoryPort } from '../../ports/account.ports';

export class ClearCustomerAccountsHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: CustomerRepositoryPort,
  ) {}

  async execute(): Promise<{ deletedCount: number }> {
    return this.uow.transaction(async (client) => {
      const deletedCount = await this.customers.deleteAll(client);
      return { deletedCount };
    });
  }
}
