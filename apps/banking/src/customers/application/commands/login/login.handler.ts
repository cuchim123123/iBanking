import type { AccessToken, AuthenticationPort, CustomerReadPort } from '../../ports/customer.ports';
import type { LoginCommand } from './login.command';

export class LoginHandler {
  constructor(
    private readonly customers: CustomerReadPort,
    private readonly auth: AuthenticationPort,
  ) {}

  async execute({ data: { username, password } }: LoginCommand): Promise<AccessToken | null> {
    const credentials = await this.customers.findCredentials(username);
    const valid = await this.auth.verifyPassword(password, credentials?.passwordHash);
    if (!credentials || !valid) return null;
    return this.auth.issueAccessToken(credentials.id);
  }
}
