import { Inject, Injectable } from '@nestjs/common';
import {
  formatSseCursor,
  parseSseCursor,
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
  type AccountBalanceSnapshotDocument,
  type PayerProjectionWatermarkDocument,
  type PaymentHistoryCaseDocument,
} from '../../../projection/infrastructure/persistence/mongo-read.service';
import { extractAccountBalanceSnapshot } from '../../../projection/application/commands/project-domain-event/account-balance.mapper';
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
      const balanceCol = this.mongoRead.collection<AccountBalanceSnapshotDocument>(
        MONGO_COLLECTIONS.ACCOUNT_BALANCE_SNAPSHOTS,
      );

      const [wm, balanceSnap] = await Promise.all([
        watermarkCol.findOne({ _id: payerId }),
        balanceCol.findOne({ _id: payerId }),
      ]);

      const lastPaymentSeq = wm ? bsonLongToBigInt(wm.maxContiguousSeq) : 0n;
      const lastBalanceSeq = balanceSnap ? bsonLongToBigInt(balanceSnap.balanceSeq) : 0n;
      const cursorStr = formatSseCursor(
        lastPaymentSeq,
        lastBalanceSeq > 0n ? lastBalanceSeq : null,
      );

      const events: SseServerEvent[] = [];
      if (afterSeq !== null) {
        const parsedCursor = parseSseCursor(afterSeq);
        if (lastPaymentSeq > parsedCursor.paymentSeq) {
          const casesCol = this.mongoRead.collection<PaymentHistoryCaseDocument>(
            MONGO_COLLECTIONS.PAYMENT_HISTORY_CASES,
          );
          const docs = (
            await casesCol.find({ payerId }).sort({ sortAtIso: -1 }).limit(limit).toArray()
          ).reverse();

          const paymentSeqStr = lastPaymentSeq.toString();
          for (const doc of docs) {
            const createdAt = doc.createdAt ?? new Date(doc.sortAtIso);
            const otpExpiresAt = doc.otpExpiresAt ?? createdAt;
            const status = normalizePublicPaymentStatus(doc.status, otpExpiresAt);

            events.push({
              id: paymentSeqStr,
              event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
              data: {
                paymentId: doc.paymentId,
                invoiceId: doc.obligationId,
                status,
                deliveryStatus: (doc.otpDeliveryStatus as OtpDeliveryState) ?? 'REQUESTED',
                amountVnd: doc.amountVndText ?? bsonLongToString(doc.amountVnd) ?? '0',
                payerSeq: paymentSeqStr,
                ...(doc.failureCode ? { failureCode: doc.failureCode } : {}),
                ...(typeof doc.releasedHold === 'boolean'
                  ? { releasedHold: doc.releasedHold }
                  : {}),
                ...(doc.otpExpiresAt ? { otpExpiresAt: doc.otpExpiresAt.toISOString() } : {}),
                ...(doc.completedAt ? { completedAt: doc.completedAt.toISOString() } : {}),
              },
            });
          }
        }

        if (
          balanceSnap &&
          lastBalanceSeq > 0n &&
          (parsedCursor.balanceSeq === null || lastBalanceSeq > parsedCursor.balanceSeq)
        ) {
          const balanceSeqStr = lastBalanceSeq.toString();
          events.push({
            id: balanceSeqStr,
            event: SSE_EVENT_NAMES.BALANCE_UPDATED,
            data: {
              postedBalanceVnd: balanceSnap.postedBalanceVnd,
              reservedVnd: balanceSnap.reservedVnd,
              availableBalanceVnd: balanceSnap.availableBalanceVnd,
              payerSeq: balanceSeqStr,
              updatedAt: balanceSnap.updatedAtIso,
            },
          });
        }
      }

      return { lastSeq: cursorStr, events };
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
            ...(typeof payload.releasedHold === 'boolean'
              ? { releasedHold: payload.releasedHold }
              : {}),
            ...(otpExpiresAt ? { otpExpiresAt } : {}),
            ...(completedAt ? { completedAt } : {}),
          },
        },
      ];
    }

    const extractedBalance = extractAccountBalanceSnapshot(event);
    if (extractedBalance) {
      return [
        {
          id: extractedBalance.balanceSeq,
          event: SSE_EVENT_NAMES.BALANCE_UPDATED,
          data: {
            postedBalanceVnd: extractedBalance.postedBalanceVnd,
            reservedVnd: extractedBalance.reservedVnd,
            availableBalanceVnd: extractedBalance.availableBalanceVnd,
            payerSeq: extractedBalance.balanceSeq,
            updatedAt: extractedBalance.updatedAtIso,
          },
        },
      ];
    }

    return [];
  }
}
