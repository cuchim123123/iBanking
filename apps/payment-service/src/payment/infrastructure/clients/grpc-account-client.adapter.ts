import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type {
  CaptureReservationRequest,
  CaptureReservationResponse,
  GetReservationResponse,
  GetWalletResponse,
  ReleaseReservationRequest,
  ReleaseReservationResponse,
  ReserveFundsRequest,
  ReserveFundsResponse,
} from '@ibanking/contracts';
import type { AccountClientPort } from '../../application/ports/payment.ports';

type RawAccountGrpcClient = grpc.Client & {
  getWallet(
    req: { payer_id: string },
    cb: (err: grpc.ServiceError | null, res: GetWalletResponse) => void,
  ): void;
  reserveFunds(
    req: ReserveFundsRequest,
    cb: (err: grpc.ServiceError | null, res: ReserveFundsResponse) => void,
  ): void;
  captureReservation(
    req: CaptureReservationRequest,
    cb: (err: grpc.ServiceError | null, res: CaptureReservationResponse) => void,
  ): void;
  releaseReservation(
    req: ReleaseReservationRequest,
    cb: (err: grpc.ServiceError | null, res: ReleaseReservationResponse) => void,
  ): void;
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

  getWallet(payerId: string): Promise<GetWalletResponse> {
    return new Promise((resolve, reject) => {
      this.client.getWallet({ payer_id: payerId }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  reserveFunds(req: ReserveFundsRequest): Promise<ReserveFundsResponse> {
    return new Promise((resolve, reject) => {
      this.client.reserveFunds(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  captureReservation(req: CaptureReservationRequest): Promise<CaptureReservationResponse> {
    return new Promise((resolve, reject) => {
      this.client.captureReservation(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  releaseReservation(req: ReleaseReservationRequest): Promise<ReleaseReservationResponse> {
    return new Promise((resolve, reject) => {
      this.client.releaseReservation(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  getReservation(paymentId: string): Promise<GetReservationResponse> {
    return new Promise((resolve, reject) => {
      this.client.getReservation({ payment_id: paymentId }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
