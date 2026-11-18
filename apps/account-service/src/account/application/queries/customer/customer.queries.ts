import type { AccountRepositoryPort, CustomerRepositoryPort } from '../../ports/account.ports';

export interface CustomerProfileDto {
  id: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
}

export interface WalletBalanceDto {
  accountId: string;
  postedBalanceVnd: string;
  reservedVnd: string;
  availableBalanceVnd: string;
}

export class CustomerQueries {
  constructor(
    private readonly customers: CustomerRepositoryPort,
    private readonly accounts: AccountRepositoryPort,
  ) {}

  async profile(payerId: string): Promise<CustomerProfileDto | null> {
    const customer = await this.customers.findById(payerId);
    if (!customer) return null;

    return {
      id: customer.id,
      username: customer.username,
      fullName: customer.fullName,
      email: customer.email,
      phone: customer.phone,
    };
  }

  async balance(payerId: string): Promise<WalletBalanceDto | null> {
    const account = await this.accounts.findByCustomerId(payerId);
    if (!account) return null;

    return {
      accountId: account.id,
      postedBalanceVnd: account.postedBalanceVnd.toString(),
      reservedVnd: account.reservedVnd.toString(),
      availableBalanceVnd: account.availableBalanceVnd.toString(),
    };
  }
}
