import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type { GetPaymentRequest, GetPaymentResponse } from '@ibanking/contracts';
import type { PaymentClientPort } from '../../application/ports/clients/payment-client.port';

type RawPaymentGrpcClient = grpc.Client & {
  getPayment(
    req: GetPaymentRequest,
    cb: (err: grpc.ServiceError | null, res: GetPaymentResponse) => void,
  ): void;
};

@Injectable()
export class GrpcPaymentClientAdapter implements PaymentClientPort, OnApplicationShutdown {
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
