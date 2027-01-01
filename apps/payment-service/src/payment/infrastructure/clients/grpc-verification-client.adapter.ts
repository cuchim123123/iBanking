import type {
  OtpVerificationPort,
  VerificationReply,
} from '../../application/ports/otp-verification.port';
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

export function verificationReply(response: VerifyChallengeResponse): VerificationReply {
  const raw: unknown = response.result;
  const name =
    typeof raw === 'number'
      ? VerifyChallengeResult[raw]
      : typeof raw === 'string'
        ? raw.replace(/^VERIFY_CHALLENGE_RESULT_/, '')
        : undefined;
  switch (name) {
    case 'SUCCESS':
      return { result: 'VERIFIED' };
    case 'ALREADY_CONSUMED':
    case 'LOCKED':
    case 'EXPIRED':
    case 'INVALID_CODE':
      return { result: name };
    case 'NOT_FOUND':
      return { result: name, reissueRequired: response.otp_reissue_required === true };
    default:
      throw new Error('Unknown Verification result');
  }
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
  implements VerificationClientPort, OtpVerificationPort, OnApplicationShutdown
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

  async verifyChallenge({
    paymentId,
    otp,
    key,
    generation,
  }: Parameters<OtpVerificationPort['verifyChallenge']>[0]): Promise<VerificationReply> {
    const response = await new Promise<VerifyChallengeResponse>((resolve, reject) => {
      this.client.verifyChallenge(
        {
          payment_id: paymentId,
          otp_code: otp,
          verify_idempotency_key: key,
          ...(generation && { expected_generation: generation }),
        },
        (err, res) => (err ? reject(err) : resolve(res)),
      );
    });
    return verificationReply(response);
  }
}
