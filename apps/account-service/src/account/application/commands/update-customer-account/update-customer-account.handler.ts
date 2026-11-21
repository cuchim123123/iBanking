import { formatUtcMicrosecondIso, uuidv7 } from '@ibanking/contracts';
import { AccountOperation, CustomerDomainViolation } from '../../../domain';
import type { CustomerAccountSummary } from '../create-customer-account/create-customer-account.handler';
import type {
  AccountOperationRepositoryPort,
  AccountOutboxPort,
  AccountRepositoryPort,
  AccountUnitOfWorkPort,
  CustomerRepositoryPort,
} from '../../ports/account.ports';

export interface UpdateCustomerAccountCommand {
  customerId: string;
  fullName?: string;
  phone?: string;
  email?: string;
  postedBalanceVnd?: bigint | string | number;
}

export type UpdateCustomerAccountResult =
  { kind: 'updated'; account: CustomerAccountSummary } | { kind: 'not_found' };

export class UpdateCustomerAccountHandler {
  constructor(
    private readonly uow: AccountUnitOfWorkPort,
    private readonly customers: CustomerRepositoryPort,
    private readonly accounts: AccountRepositoryPort,
    private readonly outbox: AccountOutboxPort,
    private readonly operations?: AccountOperationRepositoryPort,
  ) {}

  async execute(command: UpdateCustomerAccountCommand): Promise<UpdateCustomerAccountResult> {
    return this.uow.transaction(async (client) => {
      const customer = await this.customers.findById(command.customerId, client);
      if (!customer) {
        return { kind: 'not_found' };
      }

      const account =
        (await this.accounts.findByCustomerIdForUpdate?.(command.customerId, client)) ??
        (await this.accounts.findByCustomerId(command.customerId, client));
      if (!account) {
        return { kind: 'not_found' };
      }

      // 1. Update Profile if provided
      if (command.fullName || command.phone || command.email) {
        customer.updateProfile({
          fullName: command.fullName,
          phone: command.phone,
          email: command.email,
        });
        await this.customers.update(customer, client);
      }

      // 2. Update Posted Balance if provided (strictly enforcing INV-001 without touching reserved_vnd)
      const balanceChanged = command.postedBalanceVnd !== undefined;
      if (balanceChanged) {
        const previousPosted = account.postedBalanceVnd;
        account.setPostedBalance(command.postedBalanceVnd!);

        if (this.accounts.updatePostedBalance) {
          const updated = await this.accounts.updatePostedBalance(
            account.id,
            account.postedBalanceVnd,
            account.updatedAt,
            client,
          );
          if (!updated) {
            throw new CustomerDomainViolation(
              'New posted balance cannot be lower than active fund reservations (INV-001 violation)',
            );
          }
        } else {
          await this.accounts.update(account, client);
        }

        const delta = account.postedBalanceVnd - previousPosted;
        if (delta !== 0n && this.operations) {
          const operation = AccountOperation.create({
            id: uuidv7(),
            accountId: account.id,
            paymentId: uuidv7(),
            type: delta > 0n ? 'CREDIT' : 'DEBIT',
            amountVnd: delta > 0n ? delta : -delta,
            resultingPostedVnd: account.postedBalanceVnd,
            resultingReservedVnd: account.reservedVnd,
            recordedAt: account.updatedAt,
          });
          await this.operations.record(operation, client);
        }
      }

      // 3. Outbox notifications
      await this.outbox.append(
        {
          aggregateType: 'Customer',
          aggregateId: customer.id,
          eventType: 'banking.customer.updated.v1',
          topic: 'banking.customer.events.v1',
          partitionKey: customer.id,
          payload: {
            customerId: customer.id,
            accountId: account.id,
            username: customer.username,
            fullName: customer.fullName,
            phone: customer.phone,
            email: customer.email,
            postedBalanceVnd: account.postedBalanceVnd.toString(),
            updatedAt: formatUtcMicrosecondIso(new Date()),
          },
        },
        client,
      );

      if (balanceChanged) {
        await this.outbox.append(
          {
            aggregateType: 'Account',
            aggregateId: account.id,
            eventType: 'banking.customer.balance-updated.v1',
            topic: 'banking.customer.events.v1',
            partitionKey: customer.id,
            payload: {
              customerId: customer.id,
              accountId: account.id,
              postedBalanceVnd: account.postedBalanceVnd.toString(),
              reservedVnd: account.reservedVnd.toString(),
              availableBalanceVnd: account.availableBalanceVnd.toString(),
            },
          },
          client,
        );
      }

      return {
        kind: 'updated',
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
