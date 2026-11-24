import type { CustomerAccountSummary } from '../../commands/create-customer-account/create-customer-account.handler';
import type { CustomerAccountReadPort } from '../../ports/account.ports';

export class CustomerAdminQueries {
  constructor(private readonly customerAccounts: CustomerAccountReadPort) {}

  async listAccounts(): Promise<CustomerAccountSummary[]> {
    return this.customerAccounts.listAccounts();
  }
}
