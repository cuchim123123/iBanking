export const CUSTOMER_READ_PORT = Symbol('CUSTOMER_READ_PORT');

export interface CustomerProfile {
  fullName: string;
  phone: string;
  email: string;
}

export interface WalletBalance {
  postedBalanceVnd: string;
  availableBalanceVnd: string;
}

export interface CustomerReadPort {
  findCredentials(username: string): Promise<{ id: string; passwordHash: string } | null>;
  findProfile(customerId: string): Promise<CustomerProfile | null>;
  findBalance(customerId: string): Promise<WalletBalance | null>;
}
