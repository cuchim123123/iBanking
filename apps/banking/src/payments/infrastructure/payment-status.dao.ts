import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import type { PaymentStatusReadPort } from '../application/ports/payment-status-read.port';

@Injectable()
export class PaymentStatusDao implements PaymentStatusReadPort {
  constructor(private readonly prisma: PrismaService) {}

  async find(payerId: string, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: {
        id: paymentId,
        account: {
          customerId: payerId,
        },
      },
      include: {
        otpChallenges: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!payment) return null;

    const latestChallenge = payment.otpChallenges[0];
    const now = new Date();
    let computedStatus = payment.status;
    if (payment.status === 'PENDING_OTP' && latestChallenge && latestChallenge.expiresAt <= now) {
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
