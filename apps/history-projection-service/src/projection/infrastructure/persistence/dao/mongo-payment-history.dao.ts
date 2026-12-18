import { Inject, Injectable } from '@nestjs/common';
import { ReadConcern, ReadPreference, type Filter } from 'mongodb';
import {
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PaymentHistoryCaseDocument,
} from '../mongo-read.service';
import type {
  HistoryCursor,
  HistoryEntry,
  HistoryFilters,
  PaymentHistoryProjectionPort,
} from '../../../application/ports/payment-history.dao.port';
import { normalizePublicPaymentStatus } from '../../../application/shared/normalize-public-payment-status';

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toHistoryEntry(doc: PaymentHistoryCaseDocument): HistoryEntry {
  return {
    paymentId: doc.paymentId,
    invoiceId: doc.obligationId,
    amountVnd: doc.amountVndText ?? bsonLongToString(doc.amountVnd) ?? '0',
    postedAt: doc.postedAtIso ?? doc.sortAtIso,
    mssv: doc.mssv ?? doc.student?.mssv ?? null,
    studentName: doc.student?.beneficiaryNameAtPayment ?? null,
    studentCurrentName: doc.student?.currentFullName ?? null,
    faculty: doc.student?.faculty ?? null,
    enrollmentStatus: doc.student?.enrollmentStatus ?? null,
    status: normalizePublicPaymentStatus(doc.status, doc.otpExpiresAt ?? null),
    tuitionStatus: doc.tuition?.status ?? null,
    receiptDeliveryStatus: doc.receiptDeliveryStatus,
    journalId: doc.journalId ?? null,
    enrichmentSource: 'CONSOLIDATED_MONGO',
  };
}

@Injectable()
export class MongoPaymentHistoryDao implements PaymentHistoryProjectionPort {
  constructor(@Inject(MongoReadService) private readonly mongoRead: MongoReadService) {}

  async findEntries(payerId: string, paymentIds: string[]): Promise<HistoryEntry[]> {
    await this.mongoRead.ensureConnected();
    const docs = await this.mongoRead
      .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
      .find(
        { payerId, _id: { $in: paymentIds } },
        {
          readPreference: ReadPreference.primary,
          readConcern: new ReadConcern('majority'),
        },
      )
      .toArray();
    return docs.map(toHistoryEntry);
  }

  async list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]> {
    await this.mongoRead.ensureConnected();
    const clauses: Filter<PaymentHistoryCaseDocument>[] = [{ payerId }];

    if (filters?.status) {
      if (filters.status === 'PROCESSING') {
        clauses.push({ status: { $in: ['PROCESSING', 'AWAITING_UNIVERSITY'] } });
      } else {
        clauses.push({ status: filters.status });
      }
    } else {
      clauses.push({ status: 'SUCCEEDED', postedAtIso: { $ne: null } });
    }

    if (filters?.mssv) {
      clauses.push({ mssv: filters.mssv.trim().toUpperCase() });
    }

    if (filters?.q?.trim()) {
      const pattern = new RegExp(escapeRegex(filters.q.trim()), 'i');
      clauses.push({
        $or: [{ 'student.currentFullName': pattern }, { 'student.faculty': pattern }],
      });
    }

    if (cursor) {
      clauses.push({
        $or: [
          { sortAtIso: { $lt: cursor.postedAt } },
          { sortAtIso: cursor.postedAt, _id: { $lt: cursor.paymentId } },
        ],
      });
    }

    const queryFilter: Filter<PaymentHistoryCaseDocument> =
      clauses.length === 1 ? clauses[0]! : { $and: clauses };

    const docs = await this.mongoRead
      .collection<PaymentHistoryCaseDocument>(MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES)
      .find(queryFilter, {
        readPreference: ReadPreference.primary,
        readConcern: new ReadConcern('majority'),
      })
      .sort({ sortAtIso: -1, _id: -1 })
      .limit(limit)
      .toArray();

    return docs.map(toHistoryEntry);
  }
}
