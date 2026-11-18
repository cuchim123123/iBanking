import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type { ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse } from '@ibanking/contracts';
import { createGrpcClient, resolveContractProtoPath } from '@ibanking/runtime';
import type { VerificationClientPort } from '../../application/ports/verification-client.port';

export interface VerificationServiceClientInterface extends grpc.Client {
  ClaimOtpDelivery(
    request: ClaimOtpDeliveryRequest,
    callback: (error: grpc.ServiceError | null, response: ClaimOtpDeliveryResponse) => void,
  ): void;
}

@Injectable()
export class GrpcVerificationAdapter implements VerificationClientPort, OnApplicationShutdown {
  private readonly client: VerificationServiceClientInterface;

  constructor(endpoint: string) {
    const protoPath = resolveContractProtoPath(
      'ibanking/verification/v1/verification_service.proto',
    );
    this.client = createGrpcClient<VerificationServiceClientInterface>(endpoint, {
      protoPath,
      packageName: 'ibanking.verification.v1',
      serviceName: 'VerificationService',
    });
  }

  async claimOtpDelivery(paymentId: string): Promise<ClaimOtpDeliveryResponse> {
    return new Promise<ClaimOtpDeliveryResponse>((resolve, reject) => {
      this.client.ClaimOtpDelivery({ payment_id: paymentId }, (error, response) => {
        if (error) {
          reject(error);
        } else {
          resolve(response);
        }
      });
    });
  }

  onApplicationShutdown(): void {
    if (this.client && typeof this.client.close === 'function') {
      this.client.close();
    }
  }
}
