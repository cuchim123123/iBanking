import type { CustomerProfile, CustomerReadPort, WalletBalance } from '../ports/customer.ports';

export class CustomerQueries {
  constructor(private readonly customers: CustomerReadPort) {}

  profile(customerId: string): Promise<CustomerProfile | null> {
    return this.customers.findProfile(customerId);
  }

  balance(customerId: string): Promise<WalletBalance | null> {
    return this.customers.findBalance(customerId);
  }
}
