import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import type { PaymentStatusReadPort } from '../../../application/ports/dao/payment-status.dao.port';

@Injectable()
export class PrismaPaymentStatusDao implements PaymentStatusReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async find(payerId: string, paymentId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findFirst({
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
      });
      if (!payment) return null;

      const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      return { payment, now };
    });

    if (!result) return null;
    const { payment, now } = result;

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
