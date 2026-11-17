import type { CustomerAdminUnitOfWork } from '../../ports/customer-admin.port';
import type { ClearCustomerAccountsCommand } from './clear-customer-accounts.command';

export interface ClearCustomerAccountsResult {
  readonly deletedCount: number;
}

export class ClearCustomerAccountsHandler {
  constructor(private readonly uow: CustomerAdminUnitOfWork) {}

  async execute(_command?: ClearCustomerAccountsCommand): Promise<ClearCustomerAccountsResult> {
    void _command;
    const deletedCount = await this.uow.clearAllCustomerAccounts();
    return { deletedCount };
  }
}
