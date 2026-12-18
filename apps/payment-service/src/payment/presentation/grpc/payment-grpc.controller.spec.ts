import { describe, expect, it, vi } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
  ListPaymentsByPayerRequest,
  ListPaymentsByPayerResponse,
  RecoverUniversityOutcomeRequest,
  RecoverUniversityOutcomeResponse,
} from '@ibanking/contracts/grpc';
import type { PaymentInquiryPort } from '../../application/ports/payment-inquiry.port';
import type { PaymentHistoryPort } from '../../application/ports/payment-history.port';
import { InspectPaymentHandler } from '../../application/queries/inspect-payment/inspect-payment.handler';
import { InspectPaymentTimelineHandler } from '../../application/queries/inspect-payment-timeline/inspect-payment-timeline.handler';
import { GetPayerWatermarkHandler } from '../../application/queries/get-payer-watermark/get-payer-watermark.handler';
import { ListPaymentHistoryHandler } from '../../application/queries/list-payment-history/list-payment-history.handler';
import { PaymentGrpcController } from './payment-grpc.controller';
import { PaymentReadGrpcController } from './payment-read-grpc.controller';

const paymentId = 'cc24b54a-e639-44a7-b64b-bbdebb5570cd';
const payerId = '11111111-1111-4111-8111-111111111111';
const ownerCompletion = '2026-11-18T00:00:01.123456Z';
const ownerDeadline = '2026-11-18T00:05:01.123456Z';

function fixture() {
  const payments: PaymentInquiryPort = {
    findPayment: vi.fn<PaymentInquiryPort['findPayment']>(async (id, payer) =>
      id === paymentId && (!payer || payer === payerId)
        ? {
            paymentId,
            payerId,
            accountId: payerId,
            obligationId: payerId,
            studentId: 'SV001',
            amountVnd: '2000000',
            status: 'SUCCEEDED',
            failureCode: null,
            version: 4,
            createdAt: '2026-11-18T00:00:00.123456Z',
            completedAt: ownerCompletion,
            otpExpiresAt: ownerDeadline,
            termsVersion: '2026.1',
            recipientEmail: 'student@example.com',
          }
        : null,
    ),
    findTimeline: vi.fn<PaymentInquiryPort['findTimeline']>(async () => ({
      paymentId,
      status: 'SUCCEEDED',
      steps: [{ stepName: 'REVALIDATE', status: 'EXECUTED', executedAt: ownerCompletion }],
    })),
  };
  const history: PaymentHistoryPort = {
    list: vi.fn(async () => ({ rows: [], lastSeq: '9007199254740993' })),
    findPayerWatermark: vi.fn(async () => '9007199254740993'),
  };
  return {
    payments,
    history,
    controller: new PaymentReadGrpcController(
      new InspectPaymentHandler(payments),
      new InspectPaymentTimelineHandler(payments),
      new GetPayerWatermarkHandler(history),
      new ListPaymentHistoryHandler(history),
    ),
  };
}

describe('PaymentGrpcController', () => {
  it('dispatches operator recovery when protobuf supplies the empty string default', async () => {
    const recover = { execute: vi.fn().mockResolvedValue('REPLAY') };
    const controller = new PaymentGrpcController(recover);
    const call = {
      request: { payment_id: paymentId, operator_redrive: true, exported_terminal: '' },
    } as grpc.ServerUnaryCall<RecoverUniversityOutcomeRequest, RecoverUniversityOutcomeResponse>;
    const callback = vi.fn();
    await controller.recoverUniversityOutcome(call, callback);
    expect(recover.execute).toHaveBeenCalledWith({ paymentId, source: { kind: 'OPERATOR' } });
    expect(callback).toHaveBeenCalledWith(null, { result: 'REPLAY' });
  });
});

describe('PaymentReadGrpcController', () => {
  it('preserves the owner scope, exact timestamps and existing unscoped read contract', async () => {
    const { controller, payments } = fixture();
    const callback = vi.fn();
    const call = (scope: string) =>
      ({
        request: { payment_id: paymentId, payer_id: scope },
      }) as grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>;

    await controller.getPayment(call(payerId), callback);
    expect(payments.findPayment).toHaveBeenCalledWith(paymentId, payerId);
    expect(callback).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({
        status: 'SUCCEEDED',
        completed_at_iso: ownerCompletion,
        otp_expires_at_iso: ownerDeadline,
      }),
    );
    await controller.getPayment(call(paymentId), callback);
    expect(callback).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: grpc.status.NOT_FOUND }),
    );
    await controller.getPayment(call(''), callback);
    expect(payments.findPayment).toHaveBeenLastCalledWith(paymentId, undefined);
  });

  it('returns ordered timeline fields from the read port', async () => {
    const { controller, payments } = fixture();
    const callback = vi.fn();
    await controller.getPaymentTimeline(
      {
        request: { payment_id: paymentId, payer_id: payerId },
      } as grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>,
      callback,
    );
    expect(payments.findTimeline).toHaveBeenCalledWith(paymentId, payerId);
    expect(callback).toHaveBeenCalledWith(null, {
      payment_id: paymentId,
      status: 'SUCCEEDED',
      steps: [{ step_name: 'REVALIDATE', status: 'EXECUTED', executed_at_iso: ownerCompletion }],
    });
  });

  it('rejects a partial history cursor and fails explicitly when Payment storage is unavailable', async () => {
    const { controller, history } = fixture();
    const callback = vi.fn();
    const call = (request: ListPaymentsByPayerRequest) =>
      ({
        request,
      }) as grpc.ServerUnaryCall<ListPaymentsByPayerRequest, ListPaymentsByPayerResponse>;
    await controller.listPaymentsByPayer(
      call({ payer_id: payerId, limit: 21, before_payment_id: paymentId }),
      callback,
    );
    expect(callback).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: grpc.status.INVALID_ARGUMENT }),
    );
    expect(history.list).not.toHaveBeenCalled();
    await controller.listPaymentsByPayer(call({ payer_id: payerId, limit: 21 }), callback);
    expect(callback).toHaveBeenLastCalledWith(null, { items: [], last_seq: '9007199254740993' });
    vi.mocked(history.list).mockRejectedValueOnce(new Error('database offline'));
    await controller.listPaymentsByPayer(call({ payer_id: payerId, limit: 21 }), callback);
    expect(callback).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: grpc.status.UNAVAILABLE }),
    );
  });
});
