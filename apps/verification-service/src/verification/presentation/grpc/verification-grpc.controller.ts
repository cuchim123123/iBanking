import { ReissueChallengeHandler } from '../../application/commands/reissue-challenge/reissue-challenge.handler';
import {
  ChallengeAlreadyFinalizedError,
  ChallengeExpiredError,
} from '../../application/commands/shared/otp-challenge-issuance';
import { Injectable } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import {
  NON_NEGATIVE_VND_AMOUNT_REGEX,
  VerifyChallengeResult,
  ClaimOtpDeliveryResult,
  type ClaimOtpDeliveryRequest,
  type ClaimOtpDeliveryResponse,
  type CreateChallengeRequest,
  type CreateChallengeResponse,
  type VerifyChallengeRequest,
  type VerifyChallengeResponse,
} from '@ibanking/contracts';
import { ClaimOtpDeliveryHandler } from '../../application/commands/claim-otp-delivery/claim-otp-delivery.handler';
import { CreateChallengeHandler } from '../../application/commands/create-challenge/create-challenge.handler';
import { VerifyChallengeHandler } from '../../application/commands/verify-challenge/verify-challenge.handler';
import { ChallengeStoreUnavailableError } from '../../application/ports/otp-challenge-store.port';

@Injectable()
export class VerificationGrpcController {
  constructor(
    private readonly createChallengeHandler: CreateChallengeHandler,
    private readonly reissueChallengeHandler: ReissueChallengeHandler,
    private readonly verifyChallengeHandler: VerifyChallengeHandler,
    private readonly claimOtpDeliveryHandler: ClaimOtpDeliveryHandler,
  ) {}

  async createChallenge(
    call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
    callback: grpc.sendUnaryData<CreateChallengeResponse>,
  ): Promise<void> {
    await this.handleCreateOrReissue(call.request, false, callback);
  }

  async reissueChallenge(
    call: grpc.ServerUnaryCall<CreateChallengeRequest, CreateChallengeResponse>,
    callback: grpc.sendUnaryData<CreateChallengeResponse>,
  ): Promise<void> {
    await this.handleCreateOrReissue(call.request, true, callback);
  }

  private async handleCreateOrReissue(
    request: CreateChallengeRequest,
    forceReissue: boolean,
    callback: grpc.sendUnaryData<CreateChallengeResponse>,
  ): Promise<void> {
    try {
      const {
        payment_id,
        payer_id,
        recipient_email,
        amount_vnd,
        ttl_seconds,
        request_key,
        current_window_expires_at_iso,
      } = request;
      if (!NON_NEGATIVE_VND_AMOUNT_REGEX.test(String(amount_vnd ?? ''))) {
        callback({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'amount_vnd must be a non-negative integer string',
        });
        return;
      }

      const command = {
        paymentId: payment_id,
        payerId: payer_id,
        recipientEmail: recipient_email,
        amountVnd: BigInt(amount_vnd),
        ...(typeof ttl_seconds === 'number' && ttl_seconds > 0 ? { ttlSeconds: ttl_seconds } : {}),
      };
      const result = forceReissue
        ? await this.reissueChallengeHandler.execute({
            ...command,
            requestKey: request_key || undefined,
            eligibleUntil: current_window_expires_at_iso
              ? new Date(current_window_expires_at_iso)
              : undefined,
          })
        : await this.createChallengeHandler.execute(command);

      callback(null, {
        challenge_id: result.challengeId,
        expires_at_iso: result.expiresAtIso,
        ttl_seconds: result.ttlSeconds,
        generation: result.generation,
      });
    } catch (err) {
      if (err instanceof ChallengeExpiredError) {
        callback({ code: grpc.status.OUT_OF_RANGE, message: err.message });
        return;
      }
      if (err instanceof ChallengeAlreadyFinalizedError) {
        callback({
          code: grpc.status.FAILED_PRECONDITION,
          message: err.message,
        });
        return;
      }
      if (err instanceof ChallengeStoreUnavailableError) {
        callback({
          code: grpc.status.UNAVAILABLE,
          message: 'OTP cache store temporarily unavailable',
        });
        return;
      }
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal gRPC error in verification challenge issuance',
      });
    }
  }

  async verifyChallenge(
    call: grpc.ServerUnaryCall<VerifyChallengeRequest, VerifyChallengeResponse>,
    callback: grpc.sendUnaryData<VerifyChallengeResponse>,
  ): Promise<void> {
    try {
      const { payment_id, otp_code, verify_idempotency_key, expected_generation } = call.request;

      const output = await this.verifyChallengeHandler.execute({
        paymentId: payment_id,
        otpCode: otp_code,
        ...(expected_generation && { expectedGeneration: expected_generation }),
        ...(verify_idempotency_key ? { verifyIdempotencyKey: verify_idempotency_key } : {}),
      });

      callback(null, {
        result: VerifyChallengeResult[output.result],
        remaining_attempts: output.remainingAttempts,
        otp_reissue_required: output.reissueRequired ?? false,
      });
    } catch (err) {
      if (err instanceof ChallengeStoreUnavailableError) {
        callback({
          code: grpc.status.UNAVAILABLE,
          message: 'OTP cache store temporarily unavailable',
        });
        return;
      }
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
      const { payment_id, expected_challenge_id } = call.request;

      const output = await this.claimOtpDeliveryHandler.execute({
        paymentId: payment_id,
        ...(expected_challenge_id ? { expectedChallengeId: expected_challenge_id } : {}),
      });

      callback(null, {
        result: ClaimOtpDeliveryResult[output.result],
        otp_code: output.result === 'SUCCESS' ? output.otpCode : '',
        recipient_email: output.result === 'SUCCESS' ? output.recipientEmail : '',
        expires_at_iso: output.expiresAtIso,
      });
    } catch (err) {
      if (err instanceof ChallengeStoreUnavailableError) {
        callback({
          code: grpc.status.UNAVAILABLE,
          message: 'OTP cache store temporarily unavailable',
        });
        return;
      }
      callback({
        code: grpc.status.INTERNAL,
        message: 'Internal gRPC error in claimOtpDelivery',
      });
    }
  }
}
