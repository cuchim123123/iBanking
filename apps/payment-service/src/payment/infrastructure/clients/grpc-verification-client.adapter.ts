import { Injectable } from '@nestjs/common';
import { createGrpcClient, grpc, resolveContractProtoPath } from '@ibanking/runtime';
import type {
  CreateChallengeRequest,
  CreateChallengeResponse,
  VerifyChallengeRequest,
  VerifyChallengeResponse,
} from '@ibanking/contracts';
import type { VerificationClientPort } from '../../application/ports/payment.ports';

type RawVerificationGrpcClient = grpc.Client & {
  createChallenge(
    req: CreateChallengeRequest,
    cb: (err: grpc.ServiceError | null, res: CreateChallengeResponse) => void,
  ): void;
  verifyChallenge(
    req: VerifyChallengeRequest,
    cb: (err: grpc.ServiceError | null, res: VerifyChallengeResponse) => void,
  ): void;
};

@Injectable()
export class GrpcVerificationClientAdapter implements VerificationClientPort {
  private readonly client: RawVerificationGrpcClient;

  constructor(serverAddress: string) {
    const protoPath = resolveContractProtoPath('verification_service.proto');
    this.client = createGrpcClient<RawVerificationGrpcClient>(serverAddress, {
      protoPath,
      packageName: 'ibanking.verification.v1',
      serviceName: 'VerificationService',
    });
  }

  createChallenge(req: CreateChallengeRequest): Promise<CreateChallengeResponse> {
    return new Promise((resolve, reject) => {
      this.client.createChallenge(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  verifyChallenge(req: VerifyChallengeRequest): Promise<VerifyChallengeResponse> {
    return new Promise((resolve, reject) => {
      this.client.verifyChallenge(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
