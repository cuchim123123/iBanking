import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type { GetReservationResponse } from '@ibanking/contracts/grpc';
import type {
  AccountClientPort,
  ReservationObservation,
} from '../../application/ports/clients/account-client.port';

type RawAccountGrpcClient = grpc.Client & {
  getReservation(
    req: { payment_id: string },
    cb: (err: grpc.ServiceError | null, res: GetReservationResponse) => void,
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

  getReservation(paymentId: string): Promise<ReservationObservation | null> {
    return new Promise((resolve, reject) => {
      this.client.getReservation({ payment_id: paymentId }, (err, res) => {
        if (err) {
          if (err.code === grpc.status.NOT_FOUND) {
            return resolve(null);
          }
          return reject(err);
        }
        resolve({
          reservationId: res.reservation_id,
          accountId: res.account_id,
          status: res.status,
          amountVnd: String(res.amount_vnd),
          createdAt: res.created_at_iso,
        });
      });
    });
  }
}
