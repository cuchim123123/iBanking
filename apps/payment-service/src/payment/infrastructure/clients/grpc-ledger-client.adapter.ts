import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type {
  GetJournalRequest,
  GetJournalResponse,
  PostCaptureJournalRequest,
  PostCaptureJournalResponse,
} from '@ibanking/contracts';
import type { LedgerClientPort } from '../../application/ports/payment.ports';

type RawLedgerGrpcClient = grpc.Client & {
  postCaptureJournal(
    req: PostCaptureJournalRequest,
    cb: (err: grpc.ServiceError | null, res: PostCaptureJournalResponse) => void,
  ): void;
  getJournal(
    req: GetJournalRequest,
    cb: (err: grpc.ServiceError | null, res: GetJournalResponse) => void,
  ): void;
};

@Injectable()
export class GrpcLedgerClientAdapter implements LedgerClientPort, OnApplicationShutdown {
  private readonly client: RawLedgerGrpcClient;

  constructor(serverAddress: string, authOptions?: GrpcClientAuthOptions) {
    const protoPath = resolveContractProtoPath('ledger_service.proto');
    this.client = createGrpcClient<RawLedgerGrpcClient>(
      serverAddress,
      {
        protoPath,
        packageName: 'ibanking.ledger.v1',
        serviceName: 'LedgerService',
      },
      {},
      authOptions,
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }

  postCaptureJournal(req: PostCaptureJournalRequest): Promise<PostCaptureJournalResponse> {
    return new Promise((resolve, reject) => {
      this.client.postCaptureJournal(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  getJournal(paymentId: string): Promise<GetJournalResponse> {
    return new Promise((resolve, reject) => {
      this.client.getJournal({ payment_id: paymentId }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
