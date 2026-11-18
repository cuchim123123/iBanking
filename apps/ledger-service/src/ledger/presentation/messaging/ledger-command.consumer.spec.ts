import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { LedgerCommandConsumer } from './ledger-command.consumer';
import type { SagaCommandEnvelope } from '@ibanking/contracts';
import type { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';

describe('LedgerCommandConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockClient: PoolClient;
  let mockPool: Pool;
  let mockPostCaptureHandler: PostCaptureJournalHandler;
  let consumer: LedgerCommandConsumer;

  beforeEach(() => {
    mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [{ event_id: sampleUuid }] }),
      release: vi.fn(),
    } as unknown as PoolClient;

    mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    } as unknown as Pool;

    mockPostCaptureHandler = {
      execute: vi.fn(),
    } as unknown as PostCaptureJournalHandler;

    consumer = new LedgerCommandConsumer(mockPool, mockPostCaptureHandler);
  });

  it('handles post-journal command and records reply in ledger_outbox_events', async () => {
    vi.mocked(mockPostCaptureHandler.execute).mockResolvedValueOnce({
      journalId: sampleUuid,
      alreadyPosted: false,
      postedAtIso: '2026-11-18T12:00:00.000000Z',
    });

    const command: SagaCommandEnvelope = {
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'POST_LEDGER',
      commandType: 'ledger.command.post-journal.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        payerAccountId: sampleUuid,
        amountVnd: '2000000',
      },
    };

    const reply = await consumer.handleCommand(command);

    expect(reply.status).toBe('SUCCESS');
    expect(reply.replyType).toBe('ledger.reply.post-journal.v1');
    expect(mockPostCaptureHandler.execute).toHaveBeenCalledWith({
      paymentId: sampleUuid,
      payerAccountId: sampleUuid,
      amountVnd: 2000000n,
    });
    expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    expect(mockClient.release).toHaveBeenCalled();
  });

  it('rolls back on handler failure and releases client', async () => {
    vi.mocked(mockPostCaptureHandler.execute).mockRejectedValueOnce(new Error('DB failure'));

    const command: SagaCommandEnvelope = {
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'POST_LEDGER',
      commandType: 'ledger.command.post-journal.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: {
        paymentId: sampleUuid,
        payerAccountId: sampleUuid,
        amountVnd: '2000000',
      },
    };

    await expect(consumer.handleCommand(command)).rejects.toThrow('DB failure');
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClient.release).toHaveBeenCalled();
  });
});
