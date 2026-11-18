import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { PoolClient } from 'pg';
import { AccountCommandConsumer } from './account-command.consumer';
import {
  ReservationResult,
  CaptureResult,
  ReleaseResult,
  type SagaCommandEnvelope,
} from '@ibanking/contracts';
import type {
  AccountOutboxPort,
  AccountUnitOfWorkPort,
} from '../../application/ports/account.ports';
import type { ReserveFundsHandler } from '../../application/commands/reserve-funds/reserve-funds.handler';
import type { CaptureReservationHandler } from '../../application/commands/capture-reservation/capture-reservation.handler';
import type { ReleaseReservationHandler } from '../../application/commands/release-reservation/release-reservation.handler';

describe('AccountCommandConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockClient: PoolClient;
  let mockUow: AccountUnitOfWorkPort;
  let mockOutbox: AccountOutboxPort;
  let mockReserveHandler: ReserveFundsHandler;
  let mockCaptureHandler: CaptureReservationHandler;
  let mockReleaseHandler: ReleaseReservationHandler;
  let consumer: AccountCommandConsumer;

  beforeEach(() => {
    mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [{ event_id: sampleUuid }] }),
    } as unknown as PoolClient;

    mockUow = {
      transaction: vi.fn(async (fn) =>
        fn(mockClient),
      ) as unknown as AccountUnitOfWorkPort['transaction'],
      read: vi.fn(),
    };

    mockOutbox = {
      append: vi.fn().mockResolvedValue(undefined),
    };

    mockReserveHandler = {
      execute: vi.fn(),
    } as unknown as ReserveFundsHandler;

    mockCaptureHandler = {
      execute: vi.fn(),
    } as unknown as CaptureReservationHandler;

    mockReleaseHandler = {
      execute: vi.fn(),
    } as unknown as ReleaseReservationHandler;

    consumer = new AccountCommandConsumer(
      mockUow,
      mockOutbox,
      mockReserveHandler,
      mockCaptureHandler,
      mockReleaseHandler,
    );
  });

  it('handles reserve command and appends reply to outbox', async () => {
    vi.mocked(mockReserveHandler.execute).mockResolvedValueOnce({
      result: ReservationResult.SUCCESS,
      reservationId: sampleUuid,
      resultingAvailableVnd: 5000000n,
    });

    const command: SagaCommandEnvelope = {
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RESERVE',
      commandType: 'account.command.reserve-funds.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: {
        accountId: sampleUuid,
        paymentId: sampleUuid,
        amountVnd: '1000000',
      },
    };

    const reply = await consumer.handleCommand(command);

    expect(reply.status).toBe('SUCCESS');
    expect(reply.replyType).toBe('account.reply.reserve-funds.v1');
    expect(mockOutbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'banking.account.replies.v1',
        partitionKey: sampleUuid,
      }),
      mockClient,
    );
  });

  it('handles capture command and appends reply to outbox', async () => {
    vi.mocked(mockCaptureHandler.execute).mockResolvedValueOnce({
      result: CaptureResult.SUCCESS,
      capturedAmountVnd: 1000000n,
      capturedAtIso: '2026-11-18T12:00:00.000000Z',
    });

    const command: SagaCommandEnvelope = {
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'CAPTURE',
      commandType: 'account.command.capture-funds.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        amountVnd: '1000000',
      },
    };

    const reply = await consumer.handleCommand(command);
    expect(reply.status).toBe('SUCCESS');
    expect(reply.replyType).toBe('account.reply.capture-funds.v1');
  });

  it('handles release command and appends reply to outbox', async () => {
    vi.mocked(mockReleaseHandler.execute).mockResolvedValueOnce({
      result: ReleaseResult.SUCCESS,
      releasedAtIso: '2026-11-18T12:00:00.000000Z',
    });

    const command: SagaCommandEnvelope = {
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RELEASE',
      commandType: 'account.command.release-funds.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        reason: 'UNIVERSITY_DECLINED',
      },
    };

    const reply = await consumer.handleCommand(command);
    expect(reply.status).toBe('SUCCESS');
    expect(reply.replyType).toBe('account.reply.release-funds.v1');
  });
});
