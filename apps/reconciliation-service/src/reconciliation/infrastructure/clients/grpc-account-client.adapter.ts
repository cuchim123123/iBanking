import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type {
  GetReservationResponse,
  ReleaseReservationRequest,
  ReleaseReservationResponse,
  ReleaseResult,
} from '@ibanking/contracts';
import type { AccountClientPort } from '../../application/ports/clients/account-client.port';

type RawAccountGrpcClient = grpc.Client & {
  getReservation(
    req: { payment_id: string },
    cb: (err: grpc.ServiceError | null, res: GetReservationResponse) => void,
  ): void;
  releaseReservation(
    req: ReleaseReservationRequest,
    cb: (err: grpc.ServiceError | null, res: ReleaseReservationResponse) => void,
  ): void;
};

@Injectable()
export class GrpcAccountClientAdapter implements AccountClientPort, OnApplicationShutdown {
  private readonly client: RawAccountGrpcClient;

  constructor(serverAddress: string, authOptions?: GrpcClientAuthOptions) {
    const protoPath = resolveContractProtoPath('account_service.proto');
    this.client = createGrpcClient<RawAccountGrpcClient>(
      serverAddress,
      {
        protoPath,
        packageName: 'ibanking.account.v1',
        serviceName: 'AccountService',
      },
      {},
      authOptions,
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }

  getReservation(paymentId: string): Promise<GetReservationResponse | null> {
    return new Promise((resolve, reject) => {
      this.client.getReservation({ payment_id: paymentId }, (err, res) => {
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

  releaseReservation(paymentId: string, reason: string): Promise<ReleaseResult> {
    return new Promise((resolve, reject) => {
      this.client.releaseReservation({ payment_id: paymentId, reason }, (err, res) => {
        if (err) return reject(err);
        resolve(res.result);
      });
    });
  }
}
