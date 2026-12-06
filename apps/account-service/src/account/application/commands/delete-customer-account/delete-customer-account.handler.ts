import type { AccountUnitOfWorkPort, CustomerRepositoryPort } from '../../ports/account.ports';

import type { DeleteCustomerAccountCommand } from './delete-customer-account.command';

export class DeleteCustomerAccountHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: Pick<CustomerRepositoryPort, 'delete'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute({
    customerId,
  }: DeleteCustomerAccountCommand): Promise<{ kind: 'deleted' | 'not_found' | 'fixture_only' }> {
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    return this.uow.transaction(async (client) => {
      const deleted = await this.customers.delete(customerId, client);
      return deleted ? { kind: 'deleted' } : { kind: 'not_found' };
    });
  }
}
