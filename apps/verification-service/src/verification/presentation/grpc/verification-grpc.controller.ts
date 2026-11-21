import { Injectable } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type {
  ClaimOtpDeliveryRequest,
  ClaimOtpDeliveryResponse,
  CreateChallengeRequest,
  CreateChallengeResponse,
  VerifyChallengeRequest,
  VerifyChallengeResponse,
} from '@ibanking/contracts';
import { ClaimOtpDeliveryHandler } from '../../application/commands/claim-otp-delivery.handler';
import { CreateChallengeHandler } from '../../application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from '../../application/commands/verify-challenge.handler';

@Injectable()
export class VerificationGrpcController {
  constructor(
    private readonly createChallengeHandler: CreateChallengeHandler,
    private readonly verifyChallengeHandler: VerifyChallengeHandler,
    private readonly claimOtpDeliveryHandler: ClaimOtpDeliveryHandler,
    private readonly otpKey: string,
    private readonly maxAttempts: number = 3,
  ) {}

  async createChallenge(
    call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
    callback: grpc.sendUnaryData<CreateChallengeResponse>,
  ): Promise<void> {
    try {
      const { payment_id, payer_id, recipient_email, amount_vnd } = call.request;

      const result = await this.createChallengeHandler.execute({
        paymentId: payment_id,
        payerId: payer_id,
        recipientEmail: recipient_email,
        amountVnd: BigInt(amount_vnd),
        otpKey: this.otpKey,
      });

      callback(null, {
        challenge_id: result.challengeId,
        expires_at_iso: result.expiresAtIso,
        ttl_seconds: result.ttlSeconds,
      });
    } catch {
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal gRPC error in createChallenge',
      });
    }
  }

  async verifyChallenge(
    call: grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
    callback: grpc.sendUnaryData<VerifyChallengeResponse>,
  ): Promise<void> {
    try {
      const { payment_id, otp_code, verify_idempotency_key } = call.request;

      const output = await this.verifyChallengeHandler.execute({
        paymentId: payment_id,
        otpCode: otp_code,
        otpKey: this.otpKey,
        ...(verify_idempotency_key ? { verifyIdempotencyKey: verify_idempotency_key } : {}),
        maxAttempts: this.maxAttempts,
      });

      callback(null, {
        result: output.result,
        remaining_attempts: output.remainingAttempts,
      });
    } catch {
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal gRPC error in verifyChallenge',
      });
    }
  }

  async claimOtpDelivery(
    call: grpc.ServerUnaryCall<ClaimOtpDeliveryRequest, ClaimOtpDeliveryResponse>,
    callback: grpc.sendUnaryData<ClaimOtpDeliveryResponse>,
  ): Promise<void> {
    try {
      const { payment_id } = call.request;

      const output = await this.claimOtpDeliveryHandler.execute({
        paymentId: payment_id,
        otpKey: this.otpKey,
      });

      callback(null, {
        result: output.result,
        otp_code: output.otpCode,
        recipient_email: output.recipientEmail,
        expires_at_iso: output.expiresAtIso,
      });
    } catch {
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal gRPC error in claimOtpDelivery',
      });
    }
  }
}
