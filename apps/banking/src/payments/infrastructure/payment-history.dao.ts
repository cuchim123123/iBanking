import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import type { HistoryCursor, HistoryEntry, PaymentHistoryReadPort } from '../application/queries/payment-history.handler';

@Injectable()
export class PaymentHistoryDao implements PaymentHistoryReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async list(payerId: string, cursor: HistoryCursor | null, limit: number): Promise<HistoryEntry[]> {
    const where: {
      status: string;
      account: { customerId: string };
      OR?: Array<
        | { completedAt: { lt: Date } }
        | { completedAt: Date; id: { lt: string } }
      >;
    } = {
      status: 'SUCCEEDED',
      account: {
        customerId: payerId,
      },
    };

    if (cursor) {
      const cursorDate = new Date(cursor.postedAt);
      where.OR = [
        {
          completedAt: {
            lt: cursorDate,
          },
        },
        {
          completedAt: cursorDate,
          id: {
            lt: cursor.paymentId,
          },
        },
      ];
    }

    const rows = await this.prisma.payment.findMany({
      where,
      orderBy: [
        { completedAt: 'desc' },
        { id: 'desc' },
      ],
      take: limit,
      select: {
        id: true,
        obligationId: true,
        amountVnd: true,
        completedAt: true,
      },
    });

    return rows.map((r) => ({
      paymentId: r.id,
      invoiceId: r.obligationId,
      amountVnd: r.amountVnd.toString(),
      postedAt: r.completedAt ? r.completedAt.toISOString() : new Date().toISOString(),
    }));
  }
}
