import { Inject, Injectable } from '@nestjs/common';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import { ReadConcern, ReadPreference } from 'mongodb';
import {
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PaymentHistoryCaseDocument,
} from '../mongo-read.service';
import type { PaymentTimelineReadPort } from '../../../application/ports/payment-timeline.dao.port';
import { normalizePublicPaymentStatus } from '../../../application/shared/normalize-public-payment-status';

@Injectable()
export class MongoPaymentTimelineDao implements PaymentTimelineReadPort {
  constructor(@Inject(MongoReadService) private readonly mongoRead: MongoReadService) {}

  async findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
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
    const mssv = doc.mssv ?? doc.student?.mssv ?? null;

    return {
      paymentId: doc.paymentId,
      invoiceId: doc.obligationId,
      ...(mssv ? { studentId: mssv } : {}),
      mssv,
      studentName: doc.student?.beneficiaryNameAtPayment ?? null,
      studentCurrentName: doc.student?.currentFullName ?? null,
      faculty: doc.student?.faculty ?? null,
      enrollmentStatus: doc.student?.enrollmentStatus ?? null,
      tuitionStatus: doc.tuition?.status ?? null,
      journalId: doc.journalId ?? null,
      enrichmentSource: 'CONSOLIDATED_MONGO',
      amountVnd: doc.amountVndText ?? bsonLongToString(doc.amountVnd) ?? '0',
      status: normalizePublicPaymentStatus(doc.status, otpExpiresAt),
      deliveryStatus: doc.otpDeliveryStatus as
        'REQUESTED' | 'ACCEPTED_BY_SMTP' | 'FAILED' | 'UNKNOWN',
      receiptStatus: doc.receiptDeliveryStatus,
      steps: doc.timeline.map((step) => ({
        stepType: step.stepType,
        title: step.title,
        detail: step.detail,
        occurredAt: step.occurredAtIso,
      })),
    };
  }
}
