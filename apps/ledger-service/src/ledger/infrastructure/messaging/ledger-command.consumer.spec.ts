import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SagaCommandEnvelope } from '@ibanking/contracts/saga-commands';
import { InboxPayloadConflictError } from '@ibanking/runtime/kafka-consumer.runner';
import { ProcessLedgerSagaCommandHandler } from '../../application/commands/process-ledger-saga-command/process-ledger-saga-command.handler';
import type {
  LedgerUnitOfWorkPort,
  LedgerUnitOfWorkRepositories,
} from '../../application/ports/ledger-unit-of-work.port';
import { Journal } from '../../domain/entities/journal.entity';
import { LedgerCommandConsumer } from './ledger-command.consumer';

describe('LedgerCommandConsumer', () => {
  const paymentId = '01933df5-0000-7000-8000-000000000001';
  const payerAccountId = '01933df5-0000-7000-8000-000000000002';
  const clearingAccountId = '01933df5-0000-7000-8000-000000000003';
  const now = () => new Date('2026-11-18T12:00:00.000Z');
  const command: SagaCommandEnvelope = {
    commandId: randomUUID(),
    correlationId: paymentId,
    sagaId: paymentId,
    sagaStep: 'POST_LEDGER',
    commandType: 'ledger.command.post-journal.v1',
    timestamp: '2026-11-18T12:00:00.000000Z',
    payload: { paymentId, payerAccountId, amountVnd: '2000000' },
  };

  let uow: LedgerUnitOfWorkPort;
  let tx: LedgerUnitOfWorkRepositories;
  let consumer: LedgerCommandConsumer;
  let committed: Journal | undefined;

  beforeEach(() => {
    committed = undefined;
    tx = {
      journals: {
        save: vi.fn(async (journal) => {
          committed = journal;
          return true;
        }),
        findByPaymentId: vi.fn().mockImplementation(async () => committed),
      },
      accounts: { findClearingAccountId: vi.fn().mockResolvedValue(clearingAccountId) },
      inbox: {
        claim: vi.fn().mockResolvedValue({ kind: 'NEW' }),
        saveAndPublish: vi.fn(),
        publish: vi.fn(),
      },
    };
    uow = { executeInTransaction: vi.fn((work) => work(tx)) };
    consumer = new LedgerCommandConsumer(new ProcessLedgerSagaCommandHandler(uow, randomUUID, now));
  });

  it('posts paired legs and saves the authoritative journal reply in the same transaction', async () => {
    const reply = await consumer.handleCommand(command, paymentId);

    expect(committed?.entries).toHaveLength(2);
    expect(committed?.isBalanced()).toBe(true);
    expect(reply).toMatchObject({
      status: 'SUCCESS',
      replyType: 'ledger.reply.post-journal.v1',
      payload: { journalId: committed?.id },
    });
    expect(tx.inbox.saveAndPublish).toHaveBeenCalledWith(
      command.commandId,
      expect.objectContaining({
        journalId: committed?.id,
        replyId: reply.replyId,
      }),
    );
    expect(uow.executeInTransaction).toHaveBeenCalledTimes(1);
  });

  it('rejects a mismatched payment key before opening a transaction', async () => {
    await expect(consumer.handleCommand(command, payerAccountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );
    expect(uow.executeInTransaction).not.toHaveBeenCalled();
  });

  it('replays a legacy success only if the journal and capture match', async () => {
    const reply = await consumer.handleCommand(command, paymentId);
    const cached = vi.mocked(tx.inbox.saveAndPublish).mock.calls[0]?.[1];
    vi.mocked(tx.inbox.claim).mockResolvedValue({ kind: 'REPLAY', reply: cached!, legacy: true });

    expect(await consumer.handleCommand(command, paymentId)).toEqual(reply);

    vi.mocked(tx.journals.findByPaymentId).mockResolvedValueOnce(null);
    await expect(consumer.handleCommand(command, paymentId)).rejects.toThrow(
      InboxPayloadConflictError,
    );

    await expect(
      consumer.handleCommand(
        {
          ...command,
          payload: { ...command.payload, amountVnd: '1000000' },
        },
        paymentId,
      ),
    ).rejects.toThrow(InboxPayloadConflictError);
    expect(tx.journals.save).toHaveBeenCalledTimes(1);
    expect(tx.inbox.publish).toHaveBeenCalledTimes(1);
  });

  it('propagates posting failures without issuing a success reply', async () => {
    vi.mocked(tx.journals.save).mockRejectedValueOnce(new Error('DB failure'));
    await expect(consumer.handleCommand(command, paymentId)).rejects.toThrow('DB failure');
    expect(tx.inbox.saveAndPublish).not.toHaveBeenCalled();
  });
});
