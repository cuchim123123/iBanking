import { Injectable } from '@nestjs/common';
import { isUniqueConstraintError } from '@ibanking/runtime/db-errors';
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
    return this.prisma.$transaction(async (tx) => {
      // Lock the payer wallet row first so admin balance edits serialize against live hold reservations.
      const locked = await tx.$queryRaw<LockedAccountRow[]>`
        SELECT id::text, posted_balance_vnd, reserved_vnd
        FROM accounts
        WHERE customer_id = ${customerId}::uuid AND role = 'PAYER'
        FOR UPDATE
      `;
      if (locked.length === 0) return null;

      const customer = await tx.customer.findUnique({ where: { id: customerId } });
      if (!customer) return null;

      const accountRow = locked[0];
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
    });
  }
}
