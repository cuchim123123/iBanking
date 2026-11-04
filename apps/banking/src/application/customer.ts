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

export class LoginHandler {
  constructor(
    private readonly customers: CustomerReadPort,
    private readonly auth: AuthenticationPort,
  ) {}

  async execute(username: string, password: string): Promise<AccessToken | null> {
    const credentials = await this.customers.findCredentials(username);
    const valid = await this.auth.verifyPassword(password, credentials?.passwordHash);
    if (!credentials || !valid) return null;
    return this.auth.issueAccessToken(credentials.id);
  }
}

export class CustomerQueries {
  constructor(private readonly customers: CustomerReadPort) {}

  profile(customerId: string): Promise<CustomerProfile | null> {
    return this.customers.findProfile(customerId);
  }

  balance(customerId: string): Promise<WalletBalance | null> {
    return this.customers.findBalance(customerId);
  }
}
