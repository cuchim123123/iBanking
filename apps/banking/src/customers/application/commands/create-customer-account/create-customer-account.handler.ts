import { randomUUID } from 'node:crypto';
import { CustomerAccount, type CustomerAccountSummary } from '../../../domain/customer-wallet';
import type { CustomerAdminUnitOfWork } from '../../ports/customer-admin.port';
import type { PasswordHasherPort } from '../../ports/password-hasher.port';
import type { CreateCustomerAccountCommand } from './create-customer-account.command';

export type CreateCustomerAccountResult =
  { kind: 'created'; account: CustomerAccountSummary } | { kind: 'username_taken' };

export class CreateCustomerAccountHandler {
  constructor(
    private readonly uow: CustomerAdminUnitOfWork,
    private readonly hasher: PasswordHasherPort,
  ) {}

  async execute({ data }: CreateCustomerAccountCommand): Promise<CreateCustomerAccountResult> {
    const account = CustomerAccount.create({
      customerId: randomUUID(),
      accountId: randomUUID(),
      username: data.username,
      fullName: data.fullName,
      phone: data.phone,
      email: data.email,
      postedBalanceVnd: data.postedBalanceVnd ?? '0',
    });

    const passwordHash = await this.hasher.hashPassword(data.password);
    const outcome = await this.uow.createCustomerAccount({ account, passwordHash });
    if (outcome === 'username_taken') {
      return { kind: 'username_taken' };
    }
    return { kind: 'created', account: account.toSummary() };
  }
}
