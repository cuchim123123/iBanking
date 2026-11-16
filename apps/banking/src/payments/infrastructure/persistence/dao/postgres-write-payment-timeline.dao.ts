import { Injectable } from '@nestjs/common';
import { bankingDomainEventSchema, type PaymentTimelineResponse } from '@ibanking/contracts';
import { Postgres } from '@ibanking/runtime/postgres';
import { formatUtcMicrosecondIso } from '../../../../database/outbox-event.writer';
import { buildProjectedTimelineStep } from '../../../application/commands/project-domain-event/timeline-step.mapper';
import type { PaymentTimelineReadPort } from '../../../application/ports/dao/payment-timeline.dao.port';
import { normalizePublicPaymentStatus } from '../../../application/shared/normalize-public-payment-status';
import type { DeliveryStatus } from '../../../application/shared/payment.types';

type WriteHeaderRow = {
  paymentId: string;
  invoiceId: string;
  mssv: string | null;
  amountVnd: string;
  status: 'PENDING_OTP' | 'PROCESSING' | 'AWAITING_UNIVERSITY' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  otpExpiresAt: Date;
  createdAt: Date;
  deliveryStatus: DeliveryStatus;
  receiptStatus: PaymentTimelineResponse['receiptStatus'];
};

type WriteOutboxRow = {
  payload: unknown;
};

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

@Injectable()
export class PostgresWritePaymentTimelineDao implements PaymentTimelineReadPort {
  constructor(private readonly db: Postgres) {}

  async findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    const [header] = await this.db.read<WriteHeaderRow>(
      `SELECT
         p.id::text AS "paymentId",
         p.obligation_id::text AS "invoiceId",
         p.mssv,
         p.amount_vnd::text AS "amountVnd",
         p.status,
         COALESCE(
           (
             SELECT oc.expires_at
             FROM otp_challenges oc
             WHERE oc.payment_id = p.id
             ORDER BY oc.created_at DESC
             LIMIT 1
           ),
           p.created_at
         ) AS "otpExpiresAt",
         p.created_at AS "createdAt",
         p.otp_delivery_status AS "deliveryStatus",
         COALESCE(
           (
             SELECT CASE ed.status
               WHEN 'ACCEPTED_BY_SMTP' THEN 'ACCEPTED_BY_SMTP'
               WHEN 'UNKNOWN' THEN 'UNKNOWN'
               WHEN 'FAILED' THEN 'FAILED'
               WHEN 'DLQ' THEN 'FAILED'
               ELSE 'QUEUED'
             END
             FROM email_deliveries ed
             WHERE ed.dedupe_key = 'RECEIPT_EMAIL:' || p.id::text
             LIMIT 1
           ),
           (
             SELECT 'QUEUED'
             FROM outbox_events oe
             WHERE oe.payer_id = $1::uuid
               AND oe.aggregate_id = p.id
               AND oe.event_type = 'banking.email.receipt-requested.v1'
             LIMIT 1
           ),
           (
             SELECT 'QUEUED'
             FROM outbox ob
             WHERE ob.payment_id = p.id
               AND ob.operation = 'RECEIPT'
             LIMIT 1
           ),
           'NOT_QUEUED'
         ) AS "receiptStatus"
       FROM payments p
       JOIN accounts a ON a.id = p.account_id
       WHERE a.customer_id = $1::uuid
         AND p.id = $2::uuid`,
      [payerId, paymentId],
    );
    if (!header) return null;

    const eventRows = await this.db.read<WriteOutboxRow>(
      `SELECT payload
       FROM outbox_events
       WHERE payer_id = $1::uuid
         AND aggregate_id = $2::uuid
         AND payer_seq IS NOT NULL`,
      [payerId, paymentId],
    );

    const projectedSteps = eventRows
      .map((row) => bankingDomainEventSchema.safeParse(row.payload))
      .filter((parsed) => parsed.success)
      .map((parsed) => buildProjectedTimelineStep(parsed.data))
      .filter((step): step is NonNullable<typeof step> => step !== null)
      .sort(
        (left, right) =>
          compareAscii(left.occurredAtIso, right.occurredAtIso) ||
          left.aggregateVersion - right.aggregateVersion ||
          compareAscii(left.eventId, right.eventId),
      );

    const steps: PaymentTimelineResponse['steps'] =
      projectedSteps.length > 0
        ? projectedSteps.map((step) => ({
            stepType: step.stepType,
            title: step.title,
            detail: step.detail,
            occurredAt: step.occurredAtIso,
          }))
        : [
            {
              stepType: 'PAYMENT_INITIATED',
              title: 'Payment initiated',
              detail: `OTP challenge issued for ${header.amountVnd} VND`,
              occurredAt: formatUtcMicrosecondIso(header.createdAt),
            },
          ];

    return {
      paymentId: header.paymentId,
      invoiceId: header.invoiceId,
      ...(header.mssv ? { studentId: header.mssv } : {}),
      mssv: header.mssv,
      enrichmentSource: 'WRITE_DB_FALLBACK',
      amountVnd: header.amountVnd,
      status: normalizePublicPaymentStatus(header.status, header.otpExpiresAt),
      deliveryStatus: header.deliveryStatus,
      receiptStatus: header.receiptStatus,
      steps,
    };
  }
}
