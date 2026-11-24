import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import {
  PAYMENT_CLIENT_PORT,
  type PaymentClientPort,
} from '../../application/ports/authoritative-read-client.port';
import type {
  PaymentStatusReadPort,
  PaymentStatusView,
} from '../../application/ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../../application/ports/payment-timeline.dao.port';
import { normalizePublicPaymentStatus } from '../../application/shared/normalize-public-payment-status';

@Injectable()
export class AuthoritativeFallbackPaymentDao
  implements PaymentStatusReadPort, PaymentTimelineReadPort
{
  private readonly logger = new Logger(AuthoritativeFallbackPaymentDao.name);

  constructor(@Inject(PAYMENT_CLIENT_PORT) private readonly paymentClient: PaymentClientPort) {}

  async find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    try {
      const payment = await this.paymentClient.getPayment(paymentId);
      if (!payment || !payment.payment_id || payment.payer_id !== payerId) {
        return null;
      }

      const createdAt = new Date(payment.created_at_iso);
      const otpExpiresAt = new Date(createdAt.getTime() + 300_000); // 5 min default OTP window

      return {
        paymentId: payment.payment_id,
        invoiceId: payment.obligation_id,
        amountVnd: payment.amount_vnd,
        status: normalizePublicPaymentStatus(
          payment.status as
            | 'PENDING_OTP'
            | 'PROCESSING'
            | 'AWAITING_UNIVERSITY'
            | 'SUCCEEDED'
            | 'FAILED'
            | 'EXPIRED',
          otpExpiresAt,
        ),
        createdAt,
        completedAt: payment.completed_at_iso ? new Date(payment.completed_at_iso) : undefined,
        failureCode: payment.failure_code || undefined,
        deliveryStatus: payment.status === 'PENDING_OTP' ? 'REQUESTED' : 'ACCEPTED_BY_SMTP',
        otpExpiresAt,
      };
    } catch (error) {
      this.logger.warn(`Authoritative getPayment fallback failed: ${(error as Error).message}`);
      return null;
    }
  }

  async findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    try {
      const [payment, timeline] = await Promise.all([
        this.paymentClient.getPayment(paymentId),
        this.paymentClient.getPaymentTimeline(paymentId),
      ]);
      if (!payment || !payment.payment_id || payment.payer_id !== payerId) {
        return null;
      }

      const createdAt = new Date(payment.created_at_iso);
      const otpExpiresAt = new Date(createdAt.getTime() + 300_000);

      return {
        paymentId: payment.payment_id,
        invoiceId: payment.obligation_id,
        ...(payment.student_id ? { studentId: payment.student_id, mssv: payment.student_id } : {}),
        studentName: null,
        studentCurrentName: null,
        faculty: null,
        enrollmentStatus: null,
        tuitionStatus: null,
        journalId: null,
        enrichmentSource: 'WRITE_DB_FALLBACK',
        amountVnd: payment.amount_vnd,
        status: normalizePublicPaymentStatus(
          payment.status as
            | 'PENDING_OTP'
            | 'PROCESSING'
            | 'AWAITING_UNIVERSITY'
            | 'SUCCEEDED'
            | 'FAILED'
            | 'EXPIRED',
          otpExpiresAt,
        ),
        deliveryStatus: payment.status === 'PENDING_OTP' ? 'REQUESTED' : 'ACCEPTED_BY_SMTP',
        receiptStatus: payment.status === 'SUCCEEDED' ? 'QUEUED' : 'NOT_QUEUED',
        steps: (timeline?.steps ?? []).map((step) => ({
          stepType: step.step_name,
          title: `Step: ${step.step_name}`,
          detail: `Status: ${step.status}`,
          occurredAt: step.executed_at_iso,
        })),
      };
    } catch (error) {
      this.logger.warn(
        `Authoritative getPaymentTimeline fallback failed: ${(error as Error).message}`,
      );
      return null;
    }
  }
}
