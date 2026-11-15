import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type { PaymentStatusReadPort } from '../../../application/ports/dao/payment-status.dao.port';

@Injectable()
export class PrismaPaymentStatusDao implements PaymentStatusReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async find(payerId: string, paymentId: string) {
    const [payment, [{ now }]] = await Promise.all([
      this.prisma.payment.findFirst({
        where: {
          id: paymentId,
          account: { customerId: payerId },
        },
        include: {
          otpChallenges: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      this.prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`,
    ]);

    if (!payment) return null;

    const latestChallenge = payment.otpChallenges[0];
    let computedStatus = payment.status;
    if (
      payment.status === 'PENDING_OTP' &&
      latestChallenge &&
      (latestChallenge.status === 'EXPIRED' || latestChallenge.expiresAt <= now)
    ) {
      computedStatus = 'EXPIRED';
    } else if (payment.status === 'AWAITING_UNIVERSITY') {
      computedStatus = 'PROCESSING';
    }

    return {
      paymentId: payment.id,
      invoiceId: payment.obligationId,
      amountVnd: payment.amountVnd.toString(),
      status: computedStatus,
      createdAt: payment.createdAt,
      completedAt: payment.completedAt ?? undefined,
      failureCode: payment.failureCode ?? undefined,
      deliveryStatus: payment.otpDeliveryStatus,
      otpExpiresAt: latestChallenge ? latestChallenge.expiresAt : payment.createdAt,
    };
  }
}
