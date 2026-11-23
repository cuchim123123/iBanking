import { describe, expect, it, vi, beforeEach } from 'vitest';
import { LedgerCommandConsumer } from './ledger-command.consumer';
import { ProcessLedgerSagaCommandHandler } from '../../application/commands/process-ledger-command/process-ledger-saga-command.handler';
import type { SagaCommandEnvelope } from '@ibanking/contracts';
import type { PostCaptureJournalHandler } from '../../application/commands/post-capture-journal/post-capture-journal.handler';
import type {
  LedgerUnitOfWorkPort,
  LedgerUnitOfWorkRepositories,
} from '../../application/ports/ledger-unit-of-work.port';

describe('LedgerCommandConsumer', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  let mockUow: LedgerUnitOfWorkPort;
  let mockRepos: LedgerUnitOfWorkRepositories;
  let mockPostCaptureHandler: PostCaptureJournalHandler;
  let consumer: LedgerCommandConsumer;

  beforeEach(() => {
    mockRepos = {
      journals: {} as never,
      accounts: {} as never,
      inbox: {
        recordIfNew: vi.fn().mockResolvedValue(true),
      },
      outbox: {
        append: vi.fn().mockResolvedValue(undefined),
      },
    };

    mockUow = {
      executeInTransaction: vi.fn().mockImplementation(async (work) => work(mockRepos)),
    };

    mockPostCaptureHandler = {
      execute: vi.fn(),
    } as unknown as PostCaptureJournalHandler;

    consumer = new LedgerCommandConsumer(
      new ProcessLedgerSagaCommandHandler(mockUow, mockPostCaptureHandler),
    );
  });

  it('handles post-journal command and records reply in ledger_outbox_events via clean ports', async () => {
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
    expect(mockRepos.inbox.recordIfNew).toHaveBeenCalledWith(
      'ledger-command-consumer',
      sampleUuid,
      'ledger.command.post-journal.v1',
    );
    expect(mockPostCaptureHandler.execute).toHaveBeenCalledWith(
      {
        paymentId: sampleUuid,
        payerAccountId: sampleUuid,
        amountVnd: 2000000n,
      },
      { journals: mockRepos.journals, accounts: mockRepos.accounts },
    );
    expect(mockRepos.outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateType: 'Ledger',
        aggregateId: sampleUuid,
        eventType: 'ledger.reply.post-journal.v1',
      }),
    );
  });

  it('propagates error when handler fails during unit of work transaction', async () => {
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
  });
});
