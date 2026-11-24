import type { CustomerAccountReadPort, WalletReadSummary } from '../../ports/account.ports';

export type GetWalletResult = WalletReadSummary;

export class GetWalletHandler {
  constructor(
    private readonly customerAccounts: Pick<CustomerAccountReadPort, 'findWalletByCustomerId'>,
  ) {}

  async execute(payerId: string): Promise<GetWalletResult | null> {
    return this.customerAccounts.findWalletByCustomerId(payerId);
  }
}
