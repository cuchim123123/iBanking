import { Inject, Injectable } from '@nestjs/common';
import {
  SSE_EVENT_NAMES,
  type BankingDomainEvent,
  type OtpDeliveryState,
  type SseServerEvent,
} from '@ibanking/contracts';
import {
  bsonLongToBigInt,
  bsonLongToString,
  MONGO_COLLECTIONS,
  MongoReadService,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
} from '../../../projection/infrastructure/persistence/mongo-read.service';
import type { SseCatchupReadPort, SseCatchupResult } from '../../application/ports/sse-stream.port';
import { normalizePublicPaymentStatus } from '../../../projection/application/shared/normalize-public-payment-status';

@Injectable()
export class MongoSseCatchupDao implements SseCatchupReadPort {
  constructor(@Inject(MongoReadService) private readonly mongoRead: MongoReadService) {}

  async loadCatchup(
    payerId: string,
    afterSeq: string | null,
    limit: number,
  ): Promise<SseCatchupResult> {
    if (!this.mongoRead.isConfigured()) {
      return { lastSeq: '0', events: [] };
    }

    try {
      await this.mongoRead.ensureConnected();
      const watermarkCol = this.mongoRead.collection<PayerProjectionWatermarkDocument>(
        MONGO_COLLECTIONS.PAYER_WATERMARKS,
      );
      const wm = await watermarkCol.findOne({ _id: payerId });
      const lastSeq = wm ? bsonLongToBigInt(wm.maxContiguousSeq).toString() : '0';

      const events: SseServerEvent[] = [];
      if (afterSeq !== null && BigInt(lastSeq) > BigInt(afterSeq)) {
        const casesCol = this.mongoRead.collection<PaymentHistoryCaseDocument>(
          MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
        );
        const docs = (
          await casesCol.find({ payerId }).sort({ sortAtIso: -1 }).limit(limit).toArray()
        ).reverse();

        for (const doc of docs) {
          const createdAt = doc.createdAt ?? new Date(doc.sortAtIso);
          const otpExpiresAt = doc.otpExpiresAt ?? createdAt;
          const status = normalizePublicPaymentStatus(doc.status, otpExpiresAt);

          events.push({
            id: lastSeq,
            event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
            data: {
              paymentId: doc.paymentId,
              invoiceId: doc.obligationId,
              status,
              deliveryStatus: (doc.otpDeliveryStatus as OtpDeliveryState) ?? 'REQUESTED',
              amountVnd: doc.amountVndText ?? bsonLongToString(doc.amountVnd) ?? '0',
              payerSeq: lastSeq,
              ...(doc.failureCode ? { failureCode: doc.failureCode } : {}),
              ...(doc.otpExpiresAt ? { otpExpiresAt: doc.otpExpiresAt.toISOString() } : {}),
              ...(doc.completedAt ? { completedAt: doc.completedAt.toISOString() } : {}),
            },
          });
        }
      }

      return { lastSeq, events };
    } catch {
      return { lastSeq: '0', events: [] };
    }
  }

  async loadAuthoritativeSnapshotForEvent(
    _payerId: string,
    rawEvent: BankingDomainEvent | Record<string, unknown>,
  ): Promise<SseServerEvent[]> {
    const event = rawEvent as Record<string, unknown>;
    const eventType = String(event.eventType ?? '');
    const seq = String(event.payerSeq ?? '0');

    if (eventType.startsWith('banking.payment.')) {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      const paymentId = String(payload.paymentId ?? event.aggregateId ?? '');
      const obligationId = String(payload.obligationId ?? '');
      const statusRaw = String(
        payload.status ??
          (eventType === 'banking.payment.captured.v1'
            ? 'SUCCEEDED'
            : eventType === 'banking.payment.failed.v1'
              ? 'FAILED'
              : eventType === 'banking.payment.expired.v1'
                ? 'EXPIRED'
                : eventType === 'banking.payment.initiated.v1'
                  ? 'PENDING_OTP'
                  : 'PROCESSING'),
      );
      const amountVnd = String(payload.amountVnd ?? '0');
      const otpExpiresAt = payload.otpExpiresAt ? String(payload.otpExpiresAt) : undefined;
      const completedAt = payload.completedAt ? String(payload.completedAt) : undefined;
      const failureCode = payload.failureCode ? String(payload.failureCode) : undefined;
      const deliveryStatus = (
        typeof payload.otpDeliveryStatus === 'string'
          ? payload.otpDeliveryStatus
          : eventType === 'banking.payment.initiated.v1'
            ? 'REQUESTED'
            : 'ACCEPTED_BY_SMTP'
      ) as OtpDeliveryState;

      const normStatus =
        statusRaw === 'SUCCEEDED'
          ? 'SUCCEEDED'
          : statusRaw === 'FAILED'
            ? 'FAILED'
            : statusRaw === 'EXPIRED'
              ? 'EXPIRED'
              : statusRaw === 'PENDING_OTP'
                ? 'PENDING_OTP'
                : 'PROCESSING';

      return [
        {
          id: seq,
          event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
          data: {
            paymentId,
            invoiceId: obligationId,
            status: normStatus,
            deliveryStatus,
            amountVnd,
            payerSeq: seq,
            ...(failureCode ? { failureCode } : {}),
            ...(otpExpiresAt ? { otpExpiresAt } : {}),
            ...(completedAt ? { completedAt } : {}),
          },
        },
      ];
    }

    if (eventType.startsWith('banking.account.')) {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      const postedBalanceVnd = String(
        payload.postedBalanceVnd ?? payload.resultingPostedVnd ?? '0',
      );
      const availableBalanceVnd = String(
        payload.availableBalanceVnd ?? payload.resultingAvailableVnd ?? '0',
      );
      const updatedAt = String(event.occurredAtUs ?? new Date().toISOString());

      return [
        {
          id: seq,
          event: SSE_EVENT_NAMES.BALANCE_UPDATED,
          data: {
            postedBalanceVnd,
            availableBalanceVnd,
            payerSeq: seq,
            updatedAt,
          },
        },
      ];
    }

    return [];
  }
}
