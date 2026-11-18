import type { CustomerAccountSummary } from '../../commands/create-customer-account/create-customer-account.handler';
import type { CustomerRepositoryPort } from '../../ports/account.ports';

export class CustomerAdminQueries {
  constructor(private readonly customers: CustomerRepositoryPort) {}

  async listAccounts(): Promise<CustomerAccountSummary[]> {
    const list = await this.customers.listAll();
    return list.map(({ customer, account }) => ({
      customerId: customer.id,
      accountId: account.id,
      username: customer.username,
      fullName: customer.fullName,
      phone: customer.phone,
      email: customer.email,
      postedBalanceVnd: account.postedBalanceVnd.toString(),
      reservedVnd: account.reservedVnd.toString(),
      availableBalanceVnd: account.availableBalanceVnd.toString(),
    }));
  }
}
