import { z } from 'zod';
import type {
  RecoverUniversityOutcomeRequest,
  RecoverUniversityOutcomeResponse,
} from '@ibanking/contracts/grpc';
import type {
  PaymentRecoveryPort,
  PaymentRecoveryResult,
} from '../../application/ports/clients/payment-recovery.port';
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type { GetPaymentRequest, GetPaymentResponse } from '@ibanking/contracts';
import type { PaymentClientPort } from '../../application/ports/clients/payment-client.port';

const resultSchema = z.enum(['APPLIED', 'REPLAY', 'CONFLICT', 'NOT_TERMINAL', 'BUSY']);

type RawPaymentGrpcClient = grpc.Client & {
  recoverUniversityOutcome(
    req: RecoverUniversityOutcomeRequest,
    cb: (err: grpc.ServiceError | null, res: RecoverUniversityOutcomeResponse) => void,
  ): void;
  getPayment(
    req: GetPaymentRequest,
    cb: (err: grpc.ServiceError | null, res: GetPaymentResponse) => void,
  ): void;
};

@Injectable()
export class GrpcPaymentClientAdapter
  implements PaymentClientPort, PaymentRecoveryPort, OnApplicationShutdown
{
  private readonly client: RawPaymentGrpcClient;

  constructor(serverAddress: string, authOptions?: GrpcClientAuthOptions) {
    const protoPath = resolveContractProtoPath('payment_service.proto');
    this.client = createGrpcClient<RawPaymentGrpcClient>(
      serverAddress,
      {
        protoPath,
        packageName: 'ibanking.payment.v1',
        serviceName: 'PaymentService',
      },
      {},
      authOptions,
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }

  async recover(
    paymentId: string,
    source: Parameters<PaymentRecoveryPort['recover']>[1],
  ): Promise<PaymentRecoveryResult> {
    const response = await new Promise<RecoverUniversityOutcomeResponse>((resolve, reject) => {
      this.client.recoverUniversityOutcome(
        {
          payment_id: paymentId,
          ...(source.kind === 'EXPORT'
            ? { exported_terminal: JSON.stringify(source.evidence) }
            : { operator_redrive: true }),
        },
        (err, res) => {
          if (err) reject(err);
          else resolve(res);
        },
      );
    });
    return resultSchema.parse(response.result);
  }

  getPayment(paymentId: string): Promise<GetPaymentResponse | null> {
    return new Promise((resolve, reject) => {
      this.client.getPayment({ payment_id: paymentId }, (err, res) => {
        if (err) {
          if (err.code === grpc.status.NOT_FOUND) {
            return resolve(null);
          }
          return reject(err);
        }
        resolve(res);
      });
    });
  }
}
