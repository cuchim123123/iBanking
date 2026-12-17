import { describe, expect, it, vi } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import type { ServerUnaryCall, sendUnaryData } from '@grpc/grpc-js';
import {
  CaptureResult,
  ReleaseResult,
  ReservationResult,
  type CaptureReservationRequest,
  type CaptureReservationResponse,
  type GetReservationRequest,
  type GetReservationResponse,
  type GetWalletRequest,
  type GetWalletResponse,
  type ReleaseReservationRequest,
  type ReleaseReservationResponse,
  type ReserveFundsRequest,
  type ReserveFundsResponse,
} from '@ibanking/contracts';
import type { CaptureReservationHandler } from '../../application/commands/capture-reservation/capture-reservation.handler';
import type { ReleaseReservationHandler } from '../../application/commands/release-reservation/release-reservation.handler';
import type { ReserveFundsHandler } from '../../application/commands/reserve-funds/reserve-funds.handler';
import type { GetReservationHandler } from '../../application/queries/get-reservation/get-reservation.handler';
import type { GetWalletHandler } from '../../application/queries/get-wallet/get-wallet.handler';
import { AccountGrpcController } from './account-grpc.controller';

describe('AccountGrpcController', () => {
  const mockGetWallet: Partial<GetWalletHandler> = {
    execute: vi.fn(async (payerId) => {
      if (payerId === 'payer-1') {
        return {
          accountId: 'acc-1',
          customerId: 'payer-1',
          accountNumber: 'ACC-100',
          postedBalanceVnd: 5_000_000n,
          reservedVnd: 1_000_000n,
          availableBalanceVnd: 4_000_000n,
          customerEmail: 'payer@example.com',
          customerFullName: 'Payer One',
        };
      }
      return null;
    }),
  };

  const mockReserve: Partial<ReserveFundsHandler> = {
    execute: vi.fn(async () => ({
      result: 'SUCCESS' as const,
      reservationId: 'pay-1',
      resultingAvailableVnd: 3_000_000n,
    })),
  };

  const mockCapture: Partial<CaptureReservationHandler> = {
    execute: vi.fn(async () => ({
      result: 'SUCCESS' as const,
      capturedAmountVnd: 2_000_000n,
      capturedAtIso: '2026-11-18T00:00:00.000000Z',
    })),
  };

  const mockRelease: Partial<ReleaseReservationHandler> = {
    execute: vi.fn(async () => ({
      result: 'SUCCESS' as const,
      releasedAtIso: '2026-11-18T00:00:00.000000Z',
    })),
  };

  const mockGetReservation: Partial<GetReservationHandler> = {
    execute: vi.fn(async (paymentId) => {
      if (paymentId === 'pay-1') {
        return {
          reservationId: 'pay-1',
          accountId: 'acc-1',
          resolvedAtIso: null,
          releaseReason: null,
          status: 'ACTIVE' as const,
          amountVnd: 2_000_000n,
          createdAtIso: '2026-11-18T00:00:00.000000Z',
        };
      }
      return null;
    }),
  };

  const controller = new AccountGrpcController(
    mockGetWallet as GetWalletHandler,
    mockReserve as ReserveFundsHandler,
    mockCapture as CaptureReservationHandler,
    mockRelease as ReleaseReservationHandler,
    mockGetReservation as GetReservationHandler,
  );

  it('handles getWallet request and returns wallet details', async () => {
    const call = { request: { payer_id: 'payer-1' } } as ServerUnaryCall<
      GetWalletRequest,
      GetWalletResponse
    >;
    const callback: sendUnaryData<GetWalletResponse> = vi.fn();

    await controller.getWallet(call, callback);

    expect(callback).toHaveBeenCalledWith(null, {
      account_id: 'acc-1',
      posted_balance_vnd: '5000000',
      reserved_vnd: '1000000',
      available_balance_vnd: '4000000',
      customer_email: 'payer@example.com',
      customer_full_name: 'Payer One',
    });
  });

  it('handles reserveFunds and returns reservation outcome', async () => {
    const call = {
      request: {
        account_id: 'acc-1',
        payment_id: 'pay-1',
        amount_vnd: 2_000_000,
      },
    } as ServerUnaryCall<ReserveFundsRequest, ReserveFundsResponse>;
    const callback: sendUnaryData<ReserveFundsResponse> = vi.fn();

    await controller.reserveFunds(call, callback);

    expect(callback).toHaveBeenCalledWith(null, {
      result: ReservationResult.SUCCESS,
      reservation_id: 'pay-1',
      resulting_available_vnd: '3000000',
    });
  });

  it('handles captureReservation and returns capture outcome', async () => {
    const call = {
      request: {
        payment_id: 'pay-1',
        amount_vnd: 2_000_000,
      },
    } as ServerUnaryCall<CaptureReservationRequest, CaptureReservationResponse>;
    const callback: sendUnaryData<CaptureReservationResponse> = vi.fn();

    await controller.captureReservation(call, callback);

    expect(callback).toHaveBeenCalledWith(null, {
      result: CaptureResult.SUCCESS,
      captured_amount_vnd: '2000000',
      captured_at_iso: '2026-11-18T00:00:00.000000Z',
    });
  });

  it('handles releaseReservation and returns release outcome', async () => {
    const call = {
      request: {
        payment_id: 'pay-1',
        reason: 'Expired',
      },
    } as ServerUnaryCall<ReleaseReservationRequest, ReleaseReservationResponse>;
    const callback: sendUnaryData<ReleaseReservationResponse> = vi.fn();

    await controller.releaseReservation(call, callback);

    expect(callback).toHaveBeenCalledWith(null, {
      result: ReleaseResult.SUCCESS,
      released_at_iso: '2026-11-18T00:00:00.000000Z',
    });
  });

  it('handles getReservation request', async () => {
    const call = {
      request: {
        payment_id: 'pay-1',
      },
    } as ServerUnaryCall<GetReservationRequest, GetReservationResponse>;
    const callback: sendUnaryData<GetReservationResponse> = vi.fn();

    await controller.getReservation(call, callback);

    expect(callback).toHaveBeenCalledWith(null, {
      reservation_id: 'pay-1',
      status: 'ACTIVE',
      account_id: 'acc-1',
      resolved_at_iso: undefined,
      release_reason: undefined,
      amount_vnd: '2000000',
      created_at_iso: '2026-11-18T00:00:00.000000Z',
    });
  });

  it('returns grpc.status.NOT_FOUND when reservation does not exist', async () => {
    const call = {
      request: {
        payment_id: 'pay-missing',
      },
    } as ServerUnaryCall<GetReservationRequest, GetReservationResponse>;
    const callback: sendUnaryData<GetReservationResponse> = vi.fn();

    await controller.getReservation(call, callback);

    expect(callback).toHaveBeenCalledWith(
      expect.objectContaining({
        code: grpc.status.NOT_FOUND,
      }),
      null,
    );
  });
});
