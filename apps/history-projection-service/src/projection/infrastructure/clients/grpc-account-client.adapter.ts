import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type { GetWalletResponse } from '@ibanking/contracts';
import type { AccountClientPort } from '../../application/ports/authoritative-read-client.port';

type RawAccountGrpcClient = grpc.Client & {
  getWallet(
    req: { payer_id: string },
    cb: (err: grpc.ServiceError | null, res: GetWalletResponse) => void,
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

  getWallet(payerId: string): Promise<GetWalletResponse> {
    return new Promise((resolve, reject) => {
      this.client.getWallet({ payer_id: payerId }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
