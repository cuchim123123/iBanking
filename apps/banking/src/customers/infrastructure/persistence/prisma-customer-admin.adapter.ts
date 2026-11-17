import { Injectable } from '@nestjs/common';
import { isUniqueConstraintError, runWithDeadlockRetry } from '@ibanking/runtime/db-errors';
import {
  appendOutboxEvent,
  nextAggregateVersion,
  prismaOutboxRunner,
} from '../../../database/outbox-event.writer';
import { PrismaService } from '../../../database/prisma.service';
import type {
  CustomerAdminReadPort,
  CustomerAdminUnitOfWork,
} from '../../application/ports/customer-admin.port';
import { CustomerAccount, type CustomerAccountSummary } from '../../domain/customer-wallet';

type LockedCustomerRow = {
  id: string;
  username: string;
  fullName: string;
  phone: string;
  email: string;
};

type LockedAccountRow = {
  id: string;
  posted_balance_vnd: bigint;
  reserved_vnd: bigint;
};

@Injectable()
export class PrismaCustomerAdminAdapter implements CustomerAdminReadPort, CustomerAdminUnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  async listCustomerAccounts(): Promise<CustomerAccountSummary[]> {
    const accounts = await this.prisma.account.findMany({
      where: { role: 'PAYER', customerId: { not: null } },
      include: { customer: true },
      orderBy: { customer: { username: 'asc' } },
    });

    return accounts
      .filter((row): row is typeof row & { customer: NonNullable<typeof row.customer> } =>
        Boolean(row.customer),
      )
      .map((row) =>
        CustomerAccount.reconstitute({
          customerId: row.customer.id,
          accountId: row.id,
          username: row.customer.username,
          fullName: row.customer.fullName,
          phone: row.customer.phone,
          email: row.customer.email,
          postedBalanceVnd: row.postedBalanceVnd,
          reservedVnd: row.reservedVnd,
        }).toSummary(),
      );
  }

  async createCustomerAccount(params: {
    account: CustomerAccount;
    passwordHash: string;
  }): Promise<'created' | 'username_taken'> {
    const summary = params.account.toSummary();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.customer.create({
          data: {
            id: summary.customerId,
            username: summary.username,
            passwordHash: params.passwordHash,
            fullName: summary.fullName,
            phone: summary.phone,
            email: summary.email,
          },
        });
        await tx.account.create({
          data: {
            id: summary.accountId,
            customerId: summary.customerId,
            role: 'PAYER',
            postedBalanceVnd: BigInt(summary.postedBalanceVnd),
            reservedVnd: 0n,
          },
        });
        await appendOutboxEvent(prismaOutboxRunner(tx), {
          eventType: 'banking.customer.created.v1',
          aggregateType: 'CustomerAccount',
          aggregateId: summary.customerId,
          aggregateVersion: 1,
          payerId: summary.customerId,
          buildPayload: (occurredAtUs) => ({
            customerId: summary.customerId,
            accountId: summary.accountId,
            username: summary.username,
            fullName: summary.fullName,
            email: summary.email,
            phone: summary.phone,
            postedBalanceVnd: summary.postedBalanceVnd,
            updatedAt: occurredAtUs,
          }),
        });
      });
      return 'created';
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return 'username_taken';
      }
      throw error;
    }
  }

  async updateCustomerAccount(
    customerId: string,
    mutate: (account: CustomerAccount) => void,
  ): Promise<CustomerAccountSummary | null> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        // Canonical Banking lock order: customers (FOR NO KEY UPDATE) -> accounts (FOR NO KEY UPDATE) -> payer_watermarks.
        // Using FOR NO KEY UPDATE serializes profile & balance edits against payment initiation and live hold/capture
        // reservations without blocking child FOREIGN KEY (FOR KEY SHARE) checks on payments or journal_entries.
        const lockedCustomers = await tx.$queryRaw<LockedCustomerRow[]>`
          SELECT
            id::text,
            username,
            full_name AS "fullName",
            phone,
            email
          FROM customers
          WHERE id = ${customerId}::uuid
          FOR NO KEY UPDATE
        `;
        if (lockedCustomers.length === 0) return null;

        const locked = await tx.$queryRaw<LockedAccountRow[]>`
          SELECT id::text, posted_balance_vnd, reserved_vnd
          FROM accounts
          WHERE customer_id = ${customerId}::uuid AND role = 'PAYER'
          FOR NO KEY UPDATE
        `;
        if (locked.length === 0) return null;

        const customer = lockedCustomers[0]!;
        const accountRow = locked[0]!;
        const aggregate = CustomerAccount.reconstitute({
          customerId: customer.id,
          accountId: accountRow.id,
          username: customer.username,
          fullName: customer.fullName,
          phone: customer.phone,
          email: customer.email,
          postedBalanceVnd: accountRow.posted_balance_vnd,
          reservedVnd: accountRow.reserved_vnd,
        });

        mutate(aggregate);
        const next = aggregate.toSummary();

        await tx.customer.update({
          where: { id: next.customerId },
          data: {
            fullName: next.fullName,
            phone: next.phone,
            email: next.email,
          },
        });
        await tx.account.update({
          where: { id: next.accountId },
          data: {
            postedBalanceVnd: BigInt(next.postedBalanceVnd),
          },
        });
        const runner = prismaOutboxRunner(tx);
        const aggregateVersion = await nextAggregateVersion(
          runner,
          'CustomerAccount',
          next.customerId,
        );
        await appendOutboxEvent(runner, {
          eventType: 'banking.customer.updated.v1',
          aggregateType: 'CustomerAccount',
          aggregateId: next.customerId,
          aggregateVersion,
          payerId: next.customerId,
          buildPayload: (occurredAtUs) => ({
            customerId: next.customerId,
            accountId: next.accountId,
            username: next.username,
            fullName: next.fullName,
            email: next.email,
            phone: next.phone,
            postedBalanceVnd: next.postedBalanceVnd,
            updatedAt: occurredAtUs,
          }),
        });

        return next;
      }),
    );
  }

  async deleteCustomerAccount(customerId: string): Promise<boolean> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const accounts = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM accounts WHERE customer_id = ${customerId}::uuid AND role = 'PAYER'
        `;
        if (accounts.length === 0) {
          const cust = await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text FROM customers WHERE id = ${customerId}::uuid
          `;
          if (cust.length === 0) return false;
          await tx.$executeRaw`DELETE FROM operations WHERE payer_id = ${customerId}::uuid`;
          await tx.$executeRaw`DELETE FROM payer_watermarks WHERE payer_id = ${customerId}::uuid`;
          await tx.$executeRaw`DELETE FROM outbox_events WHERE payer_id = ${customerId}::uuid`;
          await tx.$executeRaw`DELETE FROM customers WHERE id = ${customerId}::uuid`;
          return true;
        }

        const accountId = accounts[0]!.id;
        const payments = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM payments WHERE account_id = ${accountId}::uuid
        `;
        const paymentIds = payments.map((p) => p.id);

        if (paymentIds.length > 0) {
          await tx.$executeRaw`
            DELETE FROM email_deliveries WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM settlement_quarantine WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM university_inbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM otp_outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM otp_challenges WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM obligation_guards WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM holds WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM work_redrives WHERE work_id IN (
              SELECT id FROM outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
            )
          `;
          await tx.$executeRaw`
            DELETE FROM outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM journal_entries WHERE journal_id IN (
              SELECT id FROM journals WHERE payment_id = ANY(${paymentIds}::uuid[])
            ) OR account_id = ${accountId}::uuid
          `;
          await tx.$executeRaw`
            DELETE FROM journals WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM payments WHERE id = ANY(${paymentIds}::uuid[])
          `;
        } else {
          await tx.$executeRaw`
            DELETE FROM journal_entries WHERE account_id = ${accountId}::uuid
          `;
        }

        await tx.$executeRaw`DELETE FROM operations WHERE payer_id = ${customerId}::uuid`;
        await tx.$executeRaw`DELETE FROM payer_watermarks WHERE payer_id = ${customerId}::uuid`;
        await tx.$executeRaw`DELETE FROM outbox_events WHERE payer_id = ${customerId}::uuid`;
        await tx.$executeRaw`DELETE FROM accounts WHERE id = ${accountId}::uuid`;
        await tx.$executeRaw`DELETE FROM customers WHERE id = ${customerId}::uuid`;

        return true;
      }),
    );
  }

  async clearAllCustomerAccounts(): Promise<number> {
    return runWithDeadlockRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const payerAccounts = await tx.$queryRaw<{ id: string; customerId: string | null }[]>`
          SELECT id::text, customer_id::text AS "customerId" FROM accounts WHERE role = 'PAYER'
        `;
        if (payerAccounts.length === 0) {
          await tx.$executeRaw`DELETE FROM operations`;
          await tx.$executeRaw`DELETE FROM payer_watermarks`;
          await tx.$executeRaw`DELETE FROM outbox_events`;
          const deleted = await tx.$executeRaw`DELETE FROM customers`;
          return deleted;
        }

        const accountIds = payerAccounts.map((a) => a.id);
        const customerIds = payerAccounts
          .map((a) => a.customerId)
          .filter((id): id is string => Boolean(id));

        const payments = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM payments WHERE account_id = ANY(${accountIds}::uuid[])
        `;
        const paymentIds = payments.map((p) => p.id);

        if (paymentIds.length > 0) {
          await tx.$executeRaw`
            DELETE FROM email_deliveries WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM settlement_quarantine WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM university_inbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM otp_outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM otp_challenges WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM obligation_guards WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM holds WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM work_redrives WHERE work_id IN (
              SELECT id FROM outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
            )
          `;
          await tx.$executeRaw`
            DELETE FROM outbox WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM journal_entries WHERE journal_id IN (
              SELECT id FROM journals WHERE payment_id = ANY(${paymentIds}::uuid[])
            ) OR account_id = ANY(${accountIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM journals WHERE payment_id = ANY(${paymentIds}::uuid[])
          `;
          await tx.$executeRaw`
            DELETE FROM payments WHERE id = ANY(${paymentIds}::uuid[])
          `;
        } else {
          await tx.$executeRaw`
            DELETE FROM journal_entries WHERE account_id = ANY(${accountIds}::uuid[])
          `;
        }

        if (customerIds.length > 0) {
          await tx.$executeRaw`DELETE FROM operations WHERE payer_id = ANY(${customerIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM payer_watermarks WHERE payer_id = ANY(${customerIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM outbox_events WHERE payer_id = ANY(${customerIds}::uuid[])`;
        }
        await tx.$executeRaw`DELETE FROM accounts WHERE id = ANY(${accountIds}::uuid[])`;
        const deleted = await tx.$executeRaw`
          DELETE FROM customers WHERE id = ANY(${customerIds}::uuid[])
        `;

        return deleted;
      }),
    );
  }
}
