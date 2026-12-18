import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type {
  GetPayerWatermarkRequest,
  GetPayerWatermarkResponse,
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
  ListPaymentsByPayerRequest,
  ListPaymentsByPayerResponse,
} from '@ibanking/contracts/grpc';
import { paymentStatusEnum, type PaymentTimelineResponse } from '@ibanking/contracts/events';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import {
  type AuthoritativeHistoryReadPort,
  type AuthoritativeWatermarkReadPort,
  PaymentReadUnavailable,
} from '../../application/ports/authoritative-payment-read.port';
import type {
  HistoryCursor,
  HistoryFilters,
} from '../../application/ports/payment-history.dao.port';
import type {
  PaymentStatusReadPort,
  PaymentStatusView,
} from '../../application/ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../../application/ports/payment-timeline.dao.port';
import { normalizePublicPaymentStatus } from '../../application/shared/normalize-public-payment-status';

type Unary<Request, Response> = (
  request: Request,
  callback: (error: grpc.ServiceError | null, response?: Response) => void,
) => void;

type RawPaymentReadClient = grpc.Client & {
  getPayment: Unary<GetPaymentRequest, GetPaymentResponse>;
  getPaymentTimeline: Unary<GetPaymentTimelineRequest, GetPaymentTimelineResponse>;
  getPayerWatermark: Unary<GetPayerWatermarkRequest, GetPayerWatermarkResponse>;
  listPaymentsByPayer: Unary<ListPaymentsByPayerRequest, ListPaymentsByPayerResponse>;
};

function requiredDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new PaymentReadUnavailable('Invalid payment timestamp');
  return date;
}

function publicStatus(status: string, otpExpiresAt: Date | null) {
  const parsed = paymentStatusEnum.safeParse(status);
  if (!parsed.success) throw new PaymentReadUnavailable('Invalid payment status');
  return normalizePublicPaymentStatus(parsed.data, otpExpiresAt);
}

function lastSequence(value: string): bigint {
  if (!/^\d+$/.test(value)) throw new PaymentReadUnavailable('Invalid Payment watermark');
  return BigInt(value);
}

@Injectable()
export class GrpcPaymentReadDao
  implements
    AuthoritativeHistoryReadPort,
    AuthoritativeWatermarkReadPort,
    PaymentStatusReadPort,
    PaymentTimelineReadPort,
    OnApplicationShutdown
{
  private readonly client: RawPaymentReadClient;

  constructor(address: string, auth: GrpcClientAuthOptions) {
    this.client = createGrpcClient<RawPaymentReadClient>(
      address,
      {
        protoPath: resolveContractProtoPath('ibanking/payment/v1/payment_service.proto'),
        packageName: 'ibanking.payment.v1',
        serviceName: 'PaymentService',
      },
      {},
      auth,
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }

  async find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    const row = await this.getPayment(payerId, paymentId);
    return row && this.statusFrom(row);
  }

  async findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    const row = await this.getPayment(payerId, paymentId);
    if (!row) return null;
    const timeline = await this.call<GetPaymentTimelineResponse>((callback) =>
      this.client.getPaymentTimeline({ payer_id: payerId, payment_id: paymentId }, callback),
    );
    if (!timeline || timeline.payment_id !== paymentId) {
      throw new PaymentReadUnavailable('Payment timeline unavailable');
    }
    const status = this.statusFrom(row, timeline.status);
    return {
      paymentId,
      invoiceId: row.obligation_id,
      ...(row.student_id ? { studentId: row.student_id, mssv: row.student_id } : {}),
      amountVnd: status.amountVnd,
      status: status.status,
      deliveryStatus: 'UNKNOWN',
      receiptStatus: 'UNKNOWN',
      enrichmentSource: 'WRITE_DB_FALLBACK',
      steps: timeline.steps.map((step) => ({
        stepType: step.step_name,
        title: `Step: ${step.step_name}`,
        detail: `Status: ${step.status}`,
        occurredAt: step.executed_at_iso,
      })),
    };
  }

  async findLastSeq(payerId: string): Promise<bigint> {
    const response = await this.call<GetPayerWatermarkResponse>((callback) =>
      this.client.getPayerWatermark({ payer_id: payerId }, callback),
    );
    if (!response) throw new PaymentReadUnavailable('Payment watermark unavailable');
    return lastSequence(response.last_seq);
  }

  async listWithWatermark(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: Omit<HistoryFilters, 'searchScope'>,
  ) {
    const response = await this.call<ListPaymentsByPayerResponse>((callback) =>
      this.client.listPaymentsByPayer(
        {
          payer_id: payerId,
          limit,
          before_at_iso: cursor?.postedAt,
          before_payment_id: cursor?.paymentId,
          status: filters?.status,
          student_id: filters?.mssv,
          search: filters?.q,
        },
        callback,
      ),
    );
    if (!response) throw new PaymentReadUnavailable('Payment history unavailable');
    return {
      lastSeq: lastSequence(response.last_seq),
      rows: response.items.map((row) => ({
        paymentId: row.payment_id,
        invoiceId: row.obligation_id,
        amountVnd: row.amount_vnd,
        postedAt: row.sort_at_iso,
        mssv: row.student_id || null,
        studentName: row.beneficiary_name || null,
        status: publicStatus(
          row.status,
          row.otp_expires_at_iso ? requiredDate(row.otp_expires_at_iso) : null,
        ),
        enrichmentSource: 'WRITE_DB_FALLBACK' as const,
      })),
    };
  }

  private async getPayment(payerId: string, paymentId: string): Promise<GetPaymentResponse | null> {
    const payment = await this.call<GetPaymentResponse>((callback) =>
      this.client.getPayment({ payer_id: payerId, payment_id: paymentId }, callback),
    );
    if (!payment) return null;
    if (payment.payer_id !== payerId || payment.payment_id !== paymentId) {
      throw new PaymentReadUnavailable('Payment read identity mismatch');
    }
    return payment;
  }

  private statusFrom(row: GetPaymentResponse, paymentStatus = row.status): PaymentStatusView {
    const createdAt = requiredDate(row.created_at_iso);
    const expiry = row.otp_expires_at_iso ? requiredDate(row.otp_expires_at_iso) : null;
    return {
      paymentId: row.payment_id,
      invoiceId: row.obligation_id,
      amountVnd: row.amount_vnd,
      status: publicStatus(paymentStatus, expiry),
      createdAt,
      completedAt: row.completed_at_iso ? requiredDate(row.completed_at_iso) : undefined,
      failureCode: row.failure_code || undefined,
      deliveryStatus: 'UNKNOWN',
      otpExpiresAt: expiry,
    };
  }

  private call<Response>(
    send: (callback: (error: grpc.ServiceError | null, response?: Response) => void) => void,
  ): Promise<Response | null> {
    return new Promise((resolve, reject) =>
      send((error, response) => {
        if (error?.code === grpc.status.NOT_FOUND) return resolve(null);
        if (error || !response)
          return reject(
            new PaymentReadUnavailable('Payment service unavailable', { cause: error }),
          );
        resolve(response);
      }),
    );
  }
}
