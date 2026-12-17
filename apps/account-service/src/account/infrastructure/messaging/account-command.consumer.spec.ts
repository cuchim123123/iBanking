import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SagaCommandEnvelope } from '@ibanking/contracts/saga-commands';
import { InboxPayloadConflictError } from '@ibanking/runtime/kafka-consumer.runner';
import { ProcessAccountSagaCommandHandler } from '../../application/commands/process-account-saga-command/process-account-saga-command.handler';
import type {
  AccountSettlementTransaction,
  AccountSettlementUnitOfWork,
} from '../../application/ports/account-settlement.port';
import { Account } from '../../domain/account.entity';
import { FundReservation } from '../../domain/fund-reservation.entity';
import { AccountCommandConsumer } from './account-command.consumer';

describe('AccountCommandConsumer', () => {
  const accountId = '01933df5-0000-7000-8000-000000000001';
  const paymentId = '01933df5-0000-7000-8000-000000000002';
  const otherAccountId = '01933df5-0000-7000-8000-000000000003';
  const now = () => new Date('2026-11-18T12:00:00.000Z');
  const amountVnd = '1000000';

  const reserve: SagaCommandEnvelope = {
    commandId: randomUUID(),
    correlationId: paymentId,
    sagaId: paymentId,
    sagaStep: 'RESERVE',
    commandType: 'account.command.reserve-funds.v1',
    timestamp: '2026-11-18T12:00:00.000000Z',
    payload: { accountId, paymentId, amountVnd, ttlSeconds: 900 },
  };
  const capture: SagaCommandEnvelope = {
    ...reserve,
    commandId: randomUUID(),
    sagaStep: 'CAPTURE',
    commandType: 'account.command.capture-funds.v1',
    payload: { paymentId, amountVnd },
  };
  const release: SagaCommandEnvelope = {
    ...reserve,
    commandId: randomUUID(),
    sagaStep: 'RELEASE',
    commandType: 'account.command.release-funds.v1',
    payload: { paymentId, reason: 'UNIVERSITY_DECLINED' },
  };

  let consumer: AccountCommandConsumer;
  let tx: AccountSettlementTransaction;
  let uow: AccountSettlementUnitOfWork;
  let account: Account;
  let reservation: FundReservation;

  beforeEach(() => {
    account = Account.reconstitute({
      id: accountId,
      customerId: randomUUID(),
      accountNumber: 'ABC123',
      role: 'PAYER',
      currency: 'VND',
      postedBalanceVnd: 5_000_000n,
      reservedVnd: 1_000_000n,
      createdAt: now(),
      updatedAt: now(),
    });
    reservation = FundReservation.create({ id: paymentId, accountId, amountVnd, now: now() });
    tx = {
      lockByAccountAndReservation: vi.fn().mockResolvedValue({ account, reservation: null }),
      lockByReservation: vi.fn(async () => ({ account, reservation })),
      insertReservation: vi.fn().mockResolvedValue(true),
      updateReservation: vi.fn(async (updated) => {
        reservation = updated;
      }),
      updateAccount: vi.fn(),
      recordOperation: vi.fn(),
      appendAccountEvent: vi.fn(),
      inbox: {
        claim: vi.fn().mockResolvedValue({ kind: 'NEW' }),
        saveAndPublish: vi.fn(),
        publish: vi.fn(),
      },
    };
    uow = { transaction: vi.fn((work) => work(tx)) };
    consumer = new AccountCommandConsumer(
      new ProcessAccountSagaCommandHandler(uow, randomUUID, now),
    );
  });

  it('reserves funds and saves the reply in the same transaction', async () => {
    const reply = await consumer.handleCommand(reserve, accountId);

    expect(reply).toMatchObject({ status: 'SUCCESS', replyType: 'account.reply.reserve-funds.v1' });
    expect(account.reservedVnd).toBe(2_000_000n);
    expect(tx.recordOperation).toHaveBeenCalledTimes(1);
    expect(tx.inbox.saveAndPublish).toHaveBeenCalledWith(
      reserve.commandId,
      expect.objectContaining({
        replyId: reply.replyId,
        operation: 'RESERVE',
      }),
    );
    expect(uow.transaction).toHaveBeenCalledTimes(1);
  });

  it('captures and releases only the reservation belonging to the keyed account', async () => {
    await expect(consumer.handleCommand(capture, otherAccountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );
    await expect(consumer.handleCommand(release, otherAccountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );

    expect(reservation.status).toBe('ACTIVE');
    expect(account.reservedVnd).toBe(1_000_000n);
    expect(tx.recordOperation).not.toHaveBeenCalled();
    expect(tx.inbox.saveAndPublish).not.toHaveBeenCalled();

    const reply = await consumer.handleCommand(capture, accountId);
    expect(reply).toMatchObject({ status: 'SUCCESS', replyType: 'account.reply.capture-funds.v1' });
    expect(account.postedBalanceVnd).toBe(4_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(reservation.status).toBe('CAPTURED');
  });

  it('releases without changing posted balance or rerunning a duplicate resolution', async () => {
    const first = await consumer.handleCommand(release, accountId);
    const saved = vi.mocked(tx.inbox.saveAndPublish).mock.calls[0]?.[1];
    vi.mocked(tx.inbox.claim).mockResolvedValueOnce({
      kind: 'REPLAY',
      reply: saved!,
      legacy: false,
    });

    expect(await consumer.handleCommand(release, accountId)).toEqual(first);
    expect(first).toMatchObject({ status: 'SUCCESS', replyType: 'account.reply.release-funds.v1' });
    expect(account.postedBalanceVnd).toBe(5_000_000n);
    expect(account.reservedVnd).toBe(0n);
    expect(reservation.status).toBe('RELEASED');
    expect(tx.recordOperation).toHaveBeenCalledTimes(1);
    expect(tx.inbox.publish).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid reserve key before opening a transaction', async () => {
    await expect(consumer.handleCommand(reserve, otherAccountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );
    expect(uow.transaction).not.toHaveBeenCalled();
  });

  it('checks durable reservation evidence before replaying a legacy success', async () => {
    const first = await consumer.handleCommand(capture, accountId);
    const saved = vi.mocked(tx.inbox.saveAndPublish).mock.calls[0]?.[1];
    vi.mocked(tx.inbox.claim).mockResolvedValue({ kind: 'REPLAY', reply: saved!, legacy: true });

    expect(await consumer.handleCommand(capture, accountId)).toEqual(first);
    await expect(consumer.handleCommand(capture, otherAccountId)).rejects.toThrow(
      InboxPayloadConflictError,
    );
    expect(tx.recordOperation).toHaveBeenCalledTimes(1);
    expect(tx.inbox.publish).toHaveBeenCalledTimes(1);
  });
});
