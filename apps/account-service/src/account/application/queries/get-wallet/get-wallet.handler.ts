import type { AccountRepositoryPort, CustomerRepositoryPort } from '../../ports/account.ports';

export interface GetWalletResult {
  accountId: string;
  customerId: string;
  accountNumber: string;
  postedBalanceVnd: bigint;
  reservedVnd: bigint;
  availableBalanceVnd: bigint;
  customerEmail: string;
  customerFullName: string;
}

export class GetWalletHandler {
  constructor(
    private readonly customers: CustomerRepositoryPort,
    private readonly accounts: AccountRepositoryPort,
  ) {}

  async execute(payerId: string): Promise<GetWalletResult | null> {
    const customer = await this.customers.findById(payerId);
    if (!customer) return null;

    const account = await this.accounts.findByCustomerId(payerId);
    if (!account) return null;

    return {
      accountId: account.id,
      customerId: customer.id,
      accountNumber: account.accountNumber,
      postedBalanceVnd: account.postedBalanceVnd,
      reservedVnd: account.reservedVnd,
      availableBalanceVnd: account.availableBalanceVnd,
      customerEmail: customer.email,
      customerFullName: customer.fullName,
    };
  }
}
