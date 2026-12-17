import { Injectable, Logger } from '@nestjs/common';
import * as grpc from '@grpc/grpc-js';
import type { ServerUnaryCall, sendUnaryData } from '@grpc/grpc-js';
import type {
  CaptureReservationRequest,
  CaptureReservationResponse,
  GetReservationRequest,
  GetReservationResponse,
  GetWalletRequest,
  GetWalletResponse,
  ReleaseReservationRequest,
  ReleaseReservationResponse,
  ReserveFundsRequest,
  ReserveFundsResponse,
} from '@ibanking/contracts';
import { CaptureResult, ReleaseResult, ReservationResult } from '@ibanking/contracts/grpc';
import { ReservationIdentityConflict } from '../../domain/fund-reservation.entity';
import { CustomerDomainViolation } from '../../domain';
import { CaptureReservationHandler } from '../../application/commands/capture-reservation/capture-reservation.handler';
import { ReleaseReservationHandler } from '../../application/commands/release-reservation/release-reservation.handler';
import { ReserveFundsHandler } from '../../application/commands/reserve-funds/reserve-funds.handler';
import { GetReservationHandler } from '../../application/queries/get-reservation/get-reservation.handler';
import { GetWalletHandler } from '../../application/queries/get-wallet/get-wallet.handler';

function mapGrpcError(err: unknown, fallbackMessage: string): grpc.ServiceError {
  if (err instanceof ReservationIdentityConflict) {
    return {
      name: 'ServiceError',
      message: err.message,
      code: grpc.status.FAILED_PRECONDITION,
      details: err.message,
      metadata: new grpc.Metadata(),
    };
  }
  if (err instanceof CustomerDomainViolation) {
    return {
      name: 'ServiceError',
      message: err.message,
      code: grpc.status.INVALID_ARGUMENT,
      details: err.message,
      metadata: new grpc.Metadata(),
    };
  }
  return {
    name: 'ServiceError',
    message: fallbackMessage,
    code: grpc.status.INTERNAL,
    details: fallbackMessage,
    metadata: new grpc.Metadata(),
  };
}

function notFoundGrpcError(message: string): grpc.ServiceError {
  return {
    name: 'ServiceError',
    message,
    code: grpc.status.NOT_FOUND,
    details: message,
    metadata: new grpc.Metadata(),
  };
}

@Injectable()
export class AccountGrpcController {
  private readonly logger = new Logger(AccountGrpcController.name);

  constructor(
    private readonly getWalletHandler: GetWalletHandler,
    private readonly reserveFundsHandler: ReserveFundsHandler,
    private readonly captureReservationHandler: CaptureReservationHandler,
    private readonly releaseReservationHandler: ReleaseReservationHandler,
    private readonly getReservationHandler: GetReservationHandler,
  ) {}

  async getWallet(
    call: ServerUnaryCall<GetWalletRequest, GetWalletResponse>,
    callback: sendUnaryData<GetWalletResponse>,
  ): Promise<void> {
    try {
      const wallet = await this.getWalletHandler.execute(call.request.payer_id);
      if (!wallet) {
        callback(null, {
          account_id: '',
          posted_balance_vnd: 0,
          reserved_vnd: 0,
          available_balance_vnd: 0,
          customer_email: '',
          customer_full_name: '',
        });
        return;
      }

      callback(null, {
        account_id: wallet.accountId,
        posted_balance_vnd: wallet.postedBalanceVnd.toString(),
        reserved_vnd: wallet.reservedVnd.toString(),
        available_balance_vnd: wallet.availableBalanceVnd.toString(),
        customer_email: wallet.customerEmail,
        customer_full_name: wallet.customerFullName,
      });
    } catch (err) {
      this.logger.error(`Error in getWallet: ${(err as Error).message}`, (err as Error).stack);
      callback(mapGrpcError(err, 'Internal account service error'), null);
    }
  }

  async reserveFunds(
    call: ServerUnaryCall<ReserveFundsRequest, ReserveFundsResponse>,
    callback: sendUnaryData<ReserveFundsResponse>,
  ): Promise<void> {
    try {
      const result = await this.reserveFundsHandler.execute({
        accountId: call.request.account_id,
        paymentId: call.request.payment_id,
        amountVnd: call.request.amount_vnd,
        ttlSeconds: call.request.ttl_seconds,
      });

      callback(null, {
        result: ReservationResult[result.result],
        reservation_id: result.reservationId,
        resulting_available_vnd: result.resultingAvailableVnd.toString(),
      });
    } catch (err) {
      this.logger.error(`Error in reserveFunds: ${(err as Error).message}`, (err as Error).stack);
      callback(mapGrpcError(err, 'Internal account service error'), null);
    }
  }

  async captureReservation(
    call: ServerUnaryCall<CaptureReservationRequest, CaptureReservationResponse>,
    callback: sendUnaryData<CaptureReservationResponse>,
  ): Promise<void> {
    try {
      const result = await this.captureReservationHandler.execute({
        paymentId: call.request.payment_id,
        amountVnd: call.request.amount_vnd,
        operationReference: call.request.operation_reference,
      });

      callback(null, {
        result: CaptureResult[result.result],
        captured_amount_vnd: result.capturedAmountVnd.toString(),
        captured_at_iso: result.capturedAtIso,
      });
    } catch (err) {
      this.logger.error(
        `Error in captureReservation: ${(err as Error).message}`,
        (err as Error).stack,
      );
      callback(mapGrpcError(err, 'Internal account service error'), null);
    }
  }

  async releaseReservation(
    call: ServerUnaryCall<ReleaseReservationRequest, ReleaseReservationResponse>,
    callback: sendUnaryData<ReleaseReservationResponse>,
  ): Promise<void> {
    try {
      const result = await this.releaseReservationHandler.execute({
        paymentId: call.request.payment_id,
        reason: call.request.reason,
      });

      callback(null, {
        result: ReleaseResult[result.result],
        released_at_iso: result.releasedAtIso,
      });
    } catch (err) {
      this.logger.error(
        `Error in releaseReservation: ${(err as Error).message}`,
        (err as Error).stack,
      );
      callback(mapGrpcError(err, 'Internal account service error'), null);
    }
  }

  async getReservation(
    call: ServerUnaryCall<GetReservationRequest, GetReservationResponse>,
    callback: sendUnaryData<GetReservationResponse>,
  ): Promise<void> {
    try {
      const result = await this.getReservationHandler.execute(call.request.payment_id);
      if (!result) {
        callback(
          notFoundGrpcError(`Reservation not found for payment ${call.request.payment_id}`),
          null,
        );
        return;
      }

      callback(null, {
        reservation_id: result.reservationId,
        status: result.status,
        account_id: result.accountId,
        resolved_at_iso: result.resolvedAtIso ?? undefined,
        release_reason: result.releaseReason ?? undefined,
        amount_vnd: result.amountVnd.toString(),
        created_at_iso: result.createdAtIso,
      });
    } catch (err) {
      this.logger.error(`Error in getReservation: ${(err as Error).message}`, (err as Error).stack);
      callback(mapGrpcError(err, 'Internal account service error'), null);
    }
  }
}
