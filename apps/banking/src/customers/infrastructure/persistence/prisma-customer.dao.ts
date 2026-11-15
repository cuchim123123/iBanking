import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import type {
  CustomerProfile,
  CustomerReadPort,
  WalletBalance,
} from '../../application/ports/customer-read.dao.port';
import { CustomerIdentity, CustomerWallet } from '../../domain/customer-wallet';

@Injectable()
export class PrismaCustomerDao implements CustomerReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async findCredentials(username: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { username },
      select: { id: true, passwordHash: true },
    });
    return customer;
  }

  async findProfile(customerId: string): Promise<CustomerProfile | null> {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { fullName: true, phone: true, email: true },
    });
    if (!customer) return null;
    return CustomerIdentity.reconstitute(customer).toProfile();
  }

  async findBalance(customerId: string): Promise<WalletBalance | null> {
    const account = await this.prisma.account.findFirst({
      where: { customerId, role: 'PAYER' },
      select: { postedBalanceVnd: true, reservedVnd: true },
    });
    if (!account) return null;
    return CustomerWallet.reconstitute({
      postedBalanceVnd: account.postedBalanceVnd,
      reservedVnd: account.reservedVnd,
    }).toSnapshot();
  }
}
