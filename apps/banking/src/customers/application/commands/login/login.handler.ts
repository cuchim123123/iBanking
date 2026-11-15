import type { AccessToken, AuthenticationPort } from '../../ports/authentication.port';
import type { CustomerReadPort } from '../../ports/customer-read.dao.port';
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
