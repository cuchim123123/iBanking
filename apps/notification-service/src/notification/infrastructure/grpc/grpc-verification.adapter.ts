import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import {
  ClaimOtpDeliveryResult,
  type ClaimOtpDeliveryRequest,
  type ClaimOtpDeliveryResponse,
} from '@ibanking/contracts';
import {
  createGrpcClient,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import type { VerificationClientPort } from '../../application/ports/verification-client.port';

function normalizeClaimResult(raw: unknown): ClaimOtpDeliveryResult {
  if (typeof raw === 'number' && raw in ClaimOtpDeliveryResult) {
    return raw as ClaimOtpDeliveryResult;
  }
  if (typeof raw === 'string') {
    if (raw.includes('SUCCESS')) return ClaimOtpDeliveryResult.SUCCESS;
    if (raw.includes('NOT_FOUND')) return ClaimOtpDeliveryResult.NOT_FOUND;
    if (raw.includes('EXPIRED')) return ClaimOtpDeliveryResult.EXPIRED;
    if (raw.includes('ALREADY_CONSUMED')) return ClaimOtpDeliveryResult.ALREADY_CONSUMED;
  }
  return ClaimOtpDeliveryResult.UNSPECIFIED;
}

export interface VerificationServiceClientInterface extends grpc.Client {
  ClaimOtpDelivery(
    request: ClaimOtpDeliveryRequest,
    callback: (error: grpc.ServiceError | null, response: ClaimOtpDeliveryResponse) => void,
  ): void;
}

@Injectable()
export class GrpcVerificationAdapter implements VerificationClientPort, OnApplicationShutdown {
  private readonly client: VerificationServiceClientInterface;

  constructor(endpoint: string, authOptions?: GrpcClientAuthOptions) {
    const protoPath = resolveContractProtoPath(
      'ibanking/verification/v1/verification_service.proto',
    );
    this.client = createGrpcClient<VerificationServiceClientInterface>(
      endpoint,
      {
        protoPath,
        packageName: 'ibanking.verification.v1',
        serviceName: 'VerificationService',
      },
      {},
      authOptions,
    );
  }

  async claimOtpDelivery(
    paymentId: string,
    expectedChallengeId?: string,
  ): Promise<ClaimOtpDeliveryResponse> {
    return new Promise<ClaimOtpDeliveryResponse>((resolve, reject) => {
      this.client.ClaimOtpDelivery(
        {
          payment_id: paymentId,
          ...(expectedChallengeId ? { expected_challenge_id: expectedChallengeId } : {}),
        },
        (error, response) => {
          if (error) {
            reject(error);
          } else {
            resolve({
              ...response,
              result: normalizeClaimResult(response.result),
            });
          }
        },
      );
    });
  }

  onApplicationShutdown(): void {
    if (this.client && typeof this.client.close === 'function') {
      this.client.close();
    }
  }
}
