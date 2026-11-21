import type {
  AccessToken,
  AuthenticationPort,
  CustomerRepositoryPort,
  PasswordHasherPort,
} from '../../ports/account.ports';

export interface LoginCommand {
  username: string;
  password: string;
}

export class LoginHandler {
  constructor(
    private readonly customers: CustomerRepositoryPort,
    private readonly auth: AuthenticationPort,
    private readonly hasher: PasswordHasherPort,
  ) {}

  async execute(command: LoginCommand): Promise<AccessToken | null> {
    const normalizedUsername = command.username.trim();
    const customer = await this.customers.findByUsername(normalizedUsername);
    if (!customer) {
      await this.hasher.verifyPassword(command.password, undefined);
      return null;
    }

    const valid = await this.hasher.verifyPassword(command.password, customer.passwordHash);
    if (!valid) return null;

    return this.auth.issueAccessToken(customer.id, customer.username);
  }
}
