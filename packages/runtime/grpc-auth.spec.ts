import { afterEach, describe, expect, it } from 'vitest';
import type { ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse } from '@ibanking/contracts';
import {
  createGrpcClient,
  grpc,
  loadGrpcClientConstructor,
  resolveContractProtoPath,
  startGrpcServer,
  wrapGrpcServiceHandlers,
} from './grpc';

type RawVerificationClient = grpc.Client & {
  ClaimOtpDelivery(
    req: ClaimOtpDeliveryRequest,
    cb: (err: grpc.ServiceError | null, res: ClaimOtpDeliveryResponse) => void,
  ): void;
};

describe('VER-GRPC-01 Internal gRPC token & caller allowlist auth', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  function callClaim(client: RawVerificationClient, paymentId: string) {
    return new Promise<ClaimOtpDeliveryResponse>((resolve, reject) => {
      client.ClaimOtpDelivery({ payment_id: paymentId }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }

  it('rejects unauthenticated or disallowed callers and allows notification-service with valid token', async () => {
    const token = 'test_internal_grpc_token_min_32_characters';
    const protoPath = resolveContractProtoPath(
      'ibanking/verification/v1/verification_service.proto',
    );
    const ServiceConstructor = loadGrpcClientConstructor({
      protoPath,
      packageName: 'ibanking.verification.v1',
      serviceName: 'VerificationService',
    });

    let seenDeadline = false;
    const server = new grpc.Server();
    server.addService(
      ServiceConstructor.service,
      wrapGrpcServiceHandlers(
        {
          CreateChallenge: (
            _call: grpc.ServerUnaryCall<unknown, unknown>,
            callback: grpc.sendUnaryData<unknown>,
          ) => callback(null, {}),
          VerifyChallenge: (
            _call: grpc.ServerUnaryCall<unknown, unknown>,
            callback: grpc.sendUnaryData<unknown>,
          ) => callback(null, {}),
          ClaimOtpDelivery: (
            call: grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>,
            callback: grpc.sendUnaryData<ClaimOtpDeliveryResponse>,
          ) => {
            seenDeadline = call.getDeadline() !== Infinity;
            callback(null, {
              result: 1,
              otp_code: '654321',
              recipient_email: 'student@example.test',
              expires_at_iso: '2026-11-22T00:05:00.000000Z',
            });
          },
        },
        {
          expectedToken: token,
          allowedCallers: {
            CreateChallenge: ['payment-service'],
            VerifyChallenge: ['payment-service'],
            ClaimOtpDelivery: ['notification-service'],
          },
        },
      ),
    );

    const { boundPort, stop } = await startGrpcServer(server, 0, '127.0.0.1');
    cleanups.push(stop);

    const cfg = {
      protoPath,
      packageName: 'ibanking.verification.v1',
      serviceName: 'VerificationService',
    };

    const unauthClient = createGrpcClient<RawVerificationClient>(`127.0.0.1:${boundPort}`, cfg);
    cleanups.push(async () => unauthClient.close());
    await expect(callClaim(unauthClient, 'pay-1')).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });

    const wrongCallerClient = createGrpcClient<RawVerificationClient>(
      `127.0.0.1:${boundPort}`,
      cfg,
      {},
      { serviceId: 'payment-service', token },
    );
    cleanups.push(async () => wrongCallerClient.close());
    await expect(callClaim(wrongCallerClient, 'pay-1')).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });

    const validClient = createGrpcClient<RawVerificationClient>(
      `127.0.0.1:${boundPort}`,
      cfg,
      {},
      { serviceId: 'notification-service', token },
    );
    cleanups.push(async () => validClient.close());
    const response = await callClaim(validClient, 'pay-1');
    expect(response.otp_code).toBe('654321');
    expect(seenDeadline).toBe(true);
  });
});
