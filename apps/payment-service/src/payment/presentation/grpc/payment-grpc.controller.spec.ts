import { describe, expect, it, vi } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import type {
  GetPaymentRequest,
  GetPaymentResponse,
  GetPaymentTimelineRequest,
  GetPaymentTimelineResponse,
} from '@ibanking/contracts';
import { Payment } from '../../domain';
import type {
  PaymentRepositoryPort,
  PaymentUnitOfWorkPort,
} from '../../application/ports/payment.ports';
import { PaymentGrpcController } from './payment-grpc.controller';

describe('PaymentGrpcController', () => {
  const dummyPayment = Payment.reconstitute({
    id: 'pay-11111111-1111-1111-1111-111111111111',
    payerId: 'payer-11111111-1111-1111-1111-111111111111',
    accountId: 'acc-11111111-1111-1111-1111-111111111111',
    obligationId: 'ob-11111111-1111-1111-1111-111111111111',
    obligationVersion: '1',
    studentId: 'SV001',
    amountVnd: '2000000',
    termsVersion: '2026.1',
    recipientEmail: 'student@example.com',
    status: 'SUCCEEDED',
    failureCode: null,
    version: 4,
  });

  const mockPaymentRepo: PaymentRepositoryPort = {
    findById: vi.fn(async (id: string) =>
      id === 'pay-11111111-1111-1111-1111-111111111111' ? dummyPayment : null,
    ),
    findByIdForUpdate: vi.fn(async () => null),
    save: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  };

  const mockUow: PaymentUnitOfWorkPort = {
    transaction: vi.fn(),
    read: vi.fn(
      async () =>
        [
          {
            step_name: 'REVALIDATE',
            status: 'EXECUTED',
            executed_at: new Date('2026-11-18T00:00:00Z'),
          },
          {
            step_name: 'FINALIZATION',
            status: 'EXECUTED',
            executed_at: new Date('2026-11-18T00:00:01Z'),
          },
        ] as unknown as never[],
    ),
  };

  const controller = new PaymentGrpcController(mockPaymentRepo, mockUow);

  it('returns payment details on getPayment when found', async () => {
    const call = {
      request: { payment_id: 'pay-11111111-1111-1111-1111-111111111111' },
    } as grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>;

    const response = await new Promise<GetPaymentResponse>((resolve, reject) => {
      controller.getPayment(call, (err, res) => {
        if (err) return reject(err);
        resolve(res!);
      });
    });

    expect(response.payment_id).toBe('pay-11111111-1111-1111-1111-111111111111');
    expect(response.status).toBe('SUCCEEDED');
    expect(response.amount_vnd).toBe('2000000');
  });

  it('returns NOT_FOUND on getPayment when not found', async () => {
    const call = {
      request: { payment_id: 'pay-nonexistent' },
    } as grpc.ServerUnaryCall<GetPaymentRequest, GetPaymentResponse>;

    await expect(
      new Promise<GetPaymentResponse>((resolve, reject) => {
        controller.getPayment(call, (err, res) => {
          if (err) return reject(err);
          resolve(res!);
        });
      }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('returns timeline steps on getPaymentTimeline', async () => {
    const call = {
      request: { payment_id: 'pay-11111111-1111-1111-1111-111111111111' },
    } as grpc.ServerUnaryCall<GetPaymentTimelineRequest, GetPaymentTimelineResponse>;

    const response = await new Promise<GetPaymentTimelineResponse>((resolve, reject) => {
      controller.getPaymentTimeline(call, (err, res) => {
        if (err) return reject(err);
        resolve(res!);
      });
    });

    expect(response.payment_id).toBe('pay-11111111-1111-1111-1111-111111111111');
    expect(response.steps.length).toBe(2);
    expect(response.steps[0].step_name).toBe('REVALIDATE');
  });
});
