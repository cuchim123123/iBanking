import type {
  CustomerAccountReadPort,
  CustomerAccountReadSummary,
} from '../../ports/account.ports';

export class ListCustomerAccountsHandler {
  constructor(private readonly customerAccounts: CustomerAccountReadPort) {}

  execute(): Promise<CustomerAccountReadSummary[]> {
    return this.customerAccounts.listAccounts();
  }
}
