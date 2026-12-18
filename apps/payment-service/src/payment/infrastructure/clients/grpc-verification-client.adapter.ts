import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  createGrpcClient,
  grpc,
  type GrpcClientAuthOptions,
  resolveContractProtoPath,
} from '@ibanking/runtime';
import {
  CreateChallengeRequest,
  CreateChallengeResponse,
  VerifyChallengeRequest,
  VerifyChallengeResponse,
  VerifyChallengeResult,
} from '@ibanking/contracts';
import {
  VerificationWindowExpiredError,
  type VerificationClientPort,
} from '../../application/ports/payment.ports';

function normalizeVerifyResult(raw: unknown): VerifyChallengeResult {
  if (typeof raw === 'number' && raw in VerifyChallengeResult) {
    return raw as VerifyChallengeResult;
  }
  if (typeof raw === 'string') {
    if (raw.includes('SUCCESS')) return VerifyChallengeResult.SUCCESS;
    if (raw.includes('ALREADY_CONSUMED')) return VerifyChallengeResult.ALREADY_CONSUMED;
    if (raw.includes('INVALID_CODE')) return VerifyChallengeResult.INVALID_CODE;
    if (raw.includes('EXPIRED')) return VerifyChallengeResult.EXPIRED;
    if (raw.includes('LOCKED')) return VerifyChallengeResult.LOCKED;
    if (raw.includes('NOT_FOUND')) return VerifyChallengeResult.NOT_FOUND;
  }
  return VerifyChallengeResult.UNSPECIFIED;
}

type RawVerificationGrpcClient = grpc.Client & {
  createChallenge(
    req: CreateChallengeRequest,
    cb: (err: grpc.ServiceError | null, res: CreateChallengeResponse) => void,
  ): void;
  reissueChallenge(
    req: CreateChallengeRequest,
    cb: (err: grpc.ServiceError | null, res: CreateChallengeResponse) => void,
  ): void;
  verifyChallenge(
    req: VerifyChallengeRequest,
    cb: (err: grpc.ServiceError | null, res: VerifyChallengeResponse) => void,
  ): void;
};

@Injectable()
export class GrpcVerificationClientAdapter
  implements VerificationClientPort, OnApplicationShutdown
{
  private readonly client: RawVerificationGrpcClient;

  constructor(serverAddress: string, authOptions?: GrpcClientAuthOptions) {
    const protoPath = resolveContractProtoPath('verification_service.proto');
    this.client = createGrpcClient<RawVerificationGrpcClient>(
      serverAddress,
      {
        protoPath,
        packageName: 'ibanking.verification.v1',
        serviceName: 'VerificationService',
      },
      {},
      authOptions,
    );
  }

  onApplicationShutdown(): void {
    this.client.close();
  }

  createChallenge(req: CreateChallengeRequest): Promise<CreateChallengeResponse> {
    return new Promise((resolve, reject) => {
      this.client.createChallenge(req, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  reissueChallenge(req: CreateChallengeRequest): Promise<CreateChallengeResponse> {
    return new Promise((resolve, reject) => {
      this.client.reissueChallenge(req, (err, res) => {
        if (err?.code === grpc.status.OUT_OF_RANGE)
          return reject(new VerificationWindowExpiredError());
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  verifyChallenge(req: VerifyChallengeRequest): Promise<VerifyChallengeResponse> {
    return new Promise((resolve, reject) => {
      this.client.verifyChallenge(req, (err, res) => {
        if (err) return reject(err);
        resolve({
          ...res,
          result: normalizeVerifyResult(res.result),
        });
      });
    });
  }
}
