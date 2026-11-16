import type { CustomerAccountSummary } from '../../domain/customer-wallet';
import type { CustomerAdminReadPort } from '../ports/customer-admin.port';

export class CustomerAdminQueries {
  constructor(private readonly reader: CustomerAdminReadPort) {}

  listAccounts(): Promise<CustomerAccountSummary[]> {
    return this.reader.listCustomerAccounts();
  }
}
