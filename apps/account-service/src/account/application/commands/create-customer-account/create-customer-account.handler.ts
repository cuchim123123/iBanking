import { formatUtcMicrosecondIso, uuidv7 } from '@ibanking/contracts';
import { Account, Customer, CustomerDomainViolation, parseNonNegativeInt64 } from '../../../domain';
import type {
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  CustomerRepositoryPort,
  PasswordHasherPort,
} from '../../ports/account.ports';

export interface CreateCustomerAccountCommand {
  username: string;
  password?: string;
  passwordHash?: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd?: bigint | string | number;
}

export interface CustomerAccountSummary {
  customerId: string;
  accountId: string;
  username: string;
  fullName: string;
  phone: string;
  email: string;
  postedBalanceVnd: string;
  reservedVnd: string;
  availableBalanceVnd: string;
}

export type CreateCustomerAccountResult =
  { kind: 'created'; account: CustomerAccountSummary } | { kind: 'username_taken' };

export class CreateCustomerAccountHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: CustomerRepositoryPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly hasher: PasswordHasherPort,
    private readonly outbox: AccountOutboxPort,
  ) {}

  async execute(command: CreateCustomerAccountCommand): Promise<CreateCustomerAccountResult> {
    const existing = await this.customers.findByUsername(command.username.trim());
    if (existing) {
      return { kind: 'username_taken' };
    }

    const trimmedPasswordHash = command.passwordHash?.trim();
    const trimmedPassword = command.password?.trim();
    if (!trimmedPasswordHash && (!trimmedPassword || trimmedPassword.length < 6)) {
      throw new CustomerDomainViolation('Password (min 6 characters) or passwordHash is required');
    }

    const passwordHash = trimmedPasswordHash
      ? trimmedPasswordHash
      : await this.hasher.hashPassword(trimmedPassword as string);

    const customerId = uuidv7();
    const accountId = uuidv7();
    const accountNumber = `ACC-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const postedBalanceVnd = parseNonNegativeInt64(
      command.postedBalanceVnd ?? 0n,
      'postedBalanceVnd',
    );

    const customer = Customer.create({
      id: customerId,
      username: command.username,
      passwordHash,
      fullName: command.fullName,
      phone: command.phone,
      email: command.email,
    });

    const account = Account.create({
      id: accountId,
      customerId,
      accountNumber,
      postedBalanceVnd,
    });

    return this.uow.transaction(async (client) => {
      const created = await this.customers.save(customer, client);
      if (!created) {
        return { kind: 'username_taken' };
      }
      await this.accounts.save(account, client);

      await this.outbox.append(
        {
          aggregateType: 'Customer',
          aggregateId: customer.id,
          eventType: 'banking.customer.created.v1',
          topic: 'banking.customer.events.v1',
          partitionKey: customer.id,
          payload: {
            customerId: customer.id,
            accountId: account.id,
            username: customer.username,
            fullName: customer.fullName,
            email: customer.email,
            phone: customer.phone,
            postedBalanceVnd: account.postedBalanceVnd.toString(),
            updatedAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );

      return {
        kind: 'created',
        account: {
          customerId: customer.id,
          accountId: account.id,
          username: customer.username,
          fullName: customer.fullName,
          phone: customer.phone,
          email: customer.email,
          postedBalanceVnd: account.postedBalanceVnd.toString(),
          reservedVnd: account.reservedVnd.toString(),
          availableBalanceVnd: account.availableBalanceVnd.toString(),
        },
      };
    });
  }
}
