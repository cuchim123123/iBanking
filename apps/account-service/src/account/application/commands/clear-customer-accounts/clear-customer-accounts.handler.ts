import type { AccountUnitOfWorkPort, CustomerRepositoryPort } from '../../ports/account.ports';

export class ForbiddenClearInProductionError extends Error {
  constructor() {
    super('Bulk customer account deletion is disabled in production');
    this.name = 'ForbiddenClearInProductionError';
    Object.setPrototypeOf(this, ForbiddenClearInProductionError.prototype);
  }
}

export class ClearCustomerAccountsHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: CustomerRepositoryPort,
    private readonly nodeEnv: string = 'development',
  ) {}

  async execute(): Promise<{ deletedCount: number }> {
    if (this.nodeEnv === 'production') {
      throw new ForbiddenClearInProductionError();
    }
    return this.uow.transaction(async (client) => {
      const deletedCount = await this.customers.deleteAll(client);
      return { deletedCount };
    });
  }
}
