export const CUSTOMER_READ_PORT = Symbol('CUSTOMER_READ_PORT');
export const AUTHENTICATION_PORT = Symbol('AUTHENTICATION_PORT');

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

export interface AccessToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
}

export interface AuthenticationPort {
  verifyPassword(password: string, hash: string | undefined): Promise<boolean>;
  issueAccessToken(customerId: string): Promise<AccessToken>;
}
