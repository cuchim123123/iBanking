import { Inject, Injectable } from '@nestjs/common';
import { ReadConcern, ReadPreference } from 'mongodb';
import {
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PaymentHistoryCaseDocument,
} from '../mongo-read.service';
import type {
  PaymentStatusReadPort,
  PaymentStatusView,
} from '../../../application/ports/payment-status.dao.port';
import { normalizePublicPaymentStatus } from '../../../application/shared/normalize-public-payment-status';

@Injectable()
export class MongoPaymentStatusDao implements PaymentStatusReadPort {
  constructor(@Inject(MongoReadService) private readonly mongoRead: MongoReadService) {}

  async find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    await this.mongoRead.ensureConnected();
    const doc = await this.mongoRead
      .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
      .findOne(
        { _id: paymentId, payerId },
        {
          readPreference: ReadPreference.primary,
          readConcern: new ReadConcern('majority'),
        },
      );

    if (!doc) return null;

    const createdAt = doc.createdAt ?? new Date(doc.sortAtIso);
    const otpExpiresAt = doc.otpExpiresAt ?? createdAt;

    return {
      paymentId: doc.paymentId,
      invoiceId: doc.obligationId,
      amountVnd: doc.amountVndText ?? bsonLongToString(doc.amountVnd) ?? '0',
      status: normalizePublicPaymentStatus(doc.status, otpExpiresAt),
      createdAt,
      completedAt: doc.completedAt ?? undefined,
      failureCode: doc.failureCode ?? undefined,
      deliveryStatus: doc.otpDeliveryStatus,
      otpExpiresAt,
    };
  }
}
