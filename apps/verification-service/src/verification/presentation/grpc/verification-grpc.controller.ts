import { Injectable } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import {
  NON_NEGATIVE_VND_AMOUNT_REGEX,
  type ClaimOtpDeliveryRequest,
  type ClaimOtpDeliveryResponse,
  type CreateChallengeRequest,
  type CreateChallengeResponse,
  type VerifyChallengeRequest,
  type VerifyChallengeResponse,
} from '@ibanking/contracts';
import { ClaimOtpDeliveryHandler } from '../../application/commands/claim-otp-delivery.handler';
import {
  ChallengeAlreadyFinalizedError,
  CreateChallengeHandler,
} from '../../application/commands/create-challenge.handler';
import { VerifyChallengeHandler } from '../../application/commands/verify-challenge.handler';

@Injectable()
export class VerificationGrpcController {
  constructor(
    private readonly createChallengeHandler: CreateChallengeHandler,
    private readonly verifyChallengeHandler: VerifyChallengeHandler,
    private readonly claimOtpDeliveryHandler: ClaimOtpDeliveryHandler,
  ) {}

  async createChallenge(
    call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
    callback: grpc.sendUnaryData<CreateChallengeResponse>,
  ): Promise<void> {
    try {
      const { payment_id, payer_id, recipient_email, amount_vnd } = call.request;
      if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(String(amount_vnd ?? ''))) {
        callback({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'amount_vnd must be a non-negative integer string',
        });
        return;
      }

      const result = await this.createChallengeHandler.execute({
        paymentId: payment_id,
        payerId: payer_id,
        recipientEmail: recipient_email,
        amountVnd: BigInt(amount_vnd),
      });

      callback(null, {
        challenge_id: result.challengeId,
        expires_at_iso: result.expiresAtIso,
        ttl_seconds: result.ttlSeconds,
      });
    } catch (err) {
      if (err instanceof ChallengeAlreadyFinalizedError) {
        callback({
          code: grpc.status.FAILED_PRECONDITION,
          message: err.message,
        });
        return;
      }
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
        ...(verify_idempotency_key ? { verifyIdempotencyKey: verify_idempotency_key } : {}),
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
