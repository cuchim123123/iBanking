import type { AccessToken, AuthenticationPort, CustomerReadPort } from '../ports/customer.ports';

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
