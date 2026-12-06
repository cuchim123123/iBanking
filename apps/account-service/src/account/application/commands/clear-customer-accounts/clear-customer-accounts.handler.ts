import type { AccountUnitOfWorkPort, CustomerRepositoryPort } from '../../ports/account.ports';
import type { ClearCustomerAccountsCommand } from './clear-customer-accounts.command';

export class ClearCustomerAccountsHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: Pick<CustomerRepositoryPort, 'deleteAll'>,
    private readonly fixtureAdminEnabled = false,
  ) {}

  async execute(
    _command: ClearCustomerAccountsCommand,
  ): Promise<{ kind: 'deleted'; deletedCount: number } | { kind: 'fixture_only' }> {
    void _command;
    if (!this.fixtureAdminEnabled) return { kind: 'fixture_only' };
    return this.uow.transaction(async (client) => ({
      kind: 'deleted',
      deletedCount: await this.customers.deleteAll(client),
    }));
  }
}
