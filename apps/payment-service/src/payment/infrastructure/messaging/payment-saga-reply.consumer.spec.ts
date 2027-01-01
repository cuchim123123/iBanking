import { encodeSagaCommand } from './encode-saga-command';
import { describe, expect, it, vi } from 'vitest';
import { SAGA_COMMAND_TOPICS, sagaReplyEnvelopeSchema } from '@ibanking/contracts';
import { Payment, PaymentSaga } from '../../domain';
import { ProcessSagaReplyHandler } from '../../application/commands/process-saga-reply/process-saga-reply.handler';
import type { ParticipantEvidencePort } from '../../application/ports/participant-evidence.port';
import type { SagaReplyTransaction } from '../../application/ports/saga-reply.unit-of-work.port';
import {
  acceptedUniversityEvidence,
  prepareUniversityHold,
  testCaptureJournal,
} from '../../../../../../tests/support/university-evidence-fixture';
import { PaymentSagaReplyConsumer } from './payment-saga-reply.consumer';

const id = '01933df5-0000-7000-8000-000000000001';
const commandId = '01933df5-0000-7000-8000-000000000002';
const replyId = '01933df5-0000-7000-8000-000000000003';
const journalId = '01933df5-0000-7000-8000-000000000004';
const recordedAt = '2026-12-06T00:00:00.000000Z';
const identity = { replyId, commandId, correlationId: id, sagaId: id, timestamp: recordedAt };
const reserve = sagaReplyEnvelopeSchema.parse({
  ...identity,
  sagaStep: 'RESERVE',
  replyType: 'account.reply.reserve-funds.v1',
  status: 'SUCCESS',
  payload: { result: 'SUCCESS', reservationId: id, resultingAvailableVnd: '0' },
});
const ledger = sagaReplyEnvelopeSchema.parse({
  ...identity,
  sagaStep: 'POST_LEDGER',
  replyType: 'ledger.reply.post-journal.v1',
  status: 'SUCCESS',
  payload: { result: 'COMMITTED', journalId, postedAtIso: recordedAt },
});
const capture = sagaReplyEnvelopeSchema.parse({
  ...identity,
  sagaStep: 'CAPTURE',
  replyType: 'account.reply.capture-funds.v1',
  status: 'SUCCESS',
  payload: { result: 'SUCCESS', capturedAmountVnd: '100', capturedAtIso: recordedAt },
});
const release = sagaReplyEnvelopeSchema.parse({
  ...identity,
  sagaStep: 'RELEASE',
  replyType: 'account.reply.release-funds.v1',
  status: 'SUCCESS',
  payload: { result: 'SUCCESS', releasedAtIso: recordedAt },
});

function fixture(
  step:
    | 'AWAITING_RESERVE_REPLY'
    | 'AWAITING_CAPTURE_REPLY'
    | 'AWAITING_RELEASE_REPLY'
    | 'AWAITING_LEDGER_REPLY',
  options: { active?: boolean; accepted?: boolean } = {},
) {
  const bank = 'bank';
  const payment = Payment.create({
    createdAt: new Date(),
    id,
    payerId: id,
    accountId: id,
    obligationId: id,
    obligationVersion: '1',
    amountVnd: 100n,
    termsVersion: '1',
    recipientEmail: 'fixture@example.test',
  });
  payment.markProcessing();
  if (step !== 'AWAITING_RESERVE_REPLY') {
    prepareUniversityHold(payment, bank);
    const accepted = acceptedUniversityEvidence(payment, bank);
    expect(
      payment.recordUniversityEvidence(
        step === 'AWAITING_RELEASE_REPLY' && !options.accepted
          ? { ...accepted, outcome: 'REJECTED', code: 'ALREADY_PAID' }
          : accepted,
        bank,
        true,
      ),
    ).toBe('APPLIED');
  }
  const saga = PaymentSaga.create({
    now: new Date(),
    id,
    payload: {},
    initialStep: step,
    initialStatus: step === 'AWAITING_RELEASE_REPLY' ? 'COMPENSATING' : 'RUNNING',
  });
  if (options.active !== false) saga.recordDispatchedCommand(commandId, new Date());
  const tx = {
    now: vi.fn(async () => new Date('2026-12-06T00:00:00Z')),
    lockPayment: vi.fn(async () => payment),
    lockSaga: vi.fn(async () => saga),
    receive: vi.fn<SagaReplyTransaction['receive']>().mockResolvedValue('NEW'),
    quarantine: vi.fn(),
    savePayment: vi.fn(),
    saveSaga: vi.fn(),
    releaseGuard: vi.fn(),
    append: vi.fn(),
  };
  const inquire = vi.fn<ParticipantEvidencePort['inquire']>();
  inquire.mockImplementation(async (_id, effect) => {
    if (effect === 'POST_LEDGER') return testCaptureJournal(payment, journalId);
    return {
      kind: 'RESERVATION',
      paymentId: id,
      accountId: id,
      amountVnd: 100n,
      status: effect === 'RESERVE' ? 'ACTIVE' : effect === 'RELEASE' ? 'RELEASED' : 'CAPTURED',
    };
  });
  const transaction = vi.fn();
  const uow = {
    transaction: async <T>(work: (context: SagaReplyTransaction) => Promise<T>) => {
      transaction();
      return work(tx);
    },
  };
  const consumer = new PaymentSagaReplyConsumer(
    new ProcessSagaReplyHandler(
      uow,
      { inquire },
      bank,
      60,
      () => 'a'.repeat(64),
      encodeSagaCommand,
    ),
  );
  return {
    payment,
    saga,
    tx,
    inquire,
    transaction,
    consume: (message: typeof reserve) =>
      consumer.handleReply(message, {
        key: id,
        topic:
          message.sagaStep === 'POST_LEDGER'
            ? SAGA_COMMAND_TOPICS.LEDGER_REPLIES
            : SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES,
      }),
    consumer,
  };
}

describe('Participant reply workflow', () => {
  it('binds reserve to authoritative account and amount, then permits University', async () => {
    const f = fixture('AWAITING_RESERVE_REPLY');
    expect(await f.consume(reserve)).toBe(true);
    expect(f.payment.status).toBe('AWAITING_UNIVERSITY');
    expect(f.saga.currentStep).toBe('DISPATCH_UNIVERSITY');
    expect(f.tx.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'banking.payment.hold-placed.v1' }),
    );
  });

  it('retains the obligation guard if a reserve failure conflicts with an owner reservation', async () => {
    const f = fixture('AWAITING_RESERVE_REPLY');
    const rejected = sagaReplyEnvelopeSchema.parse({
      ...identity,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'FAILED',
      payload: { result: 'INSUFFICIENT_FUNDS', reservationId: '', resultingAvailableVnd: '0' },
    });
    expect(await f.consume(rejected)).toBe(false);
    expect(f.tx.releaseGuard).not.toHaveBeenCalled();
    expect(f.tx.quarantine).toHaveBeenCalled();
  });

  it('queues Ledger after a proven capture with matching acceptance', async () => {
    const f = fixture('AWAITING_CAPTURE_REPLY');
    expect(await f.consume(capture)).toBe(true);
    expect(f.saga.currentStep).toBe('AWAITING_LEDGER_REPLY');
    expect(f.tx.append).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ledger.command.post-journal.v1', partitionKey: id }),
    );
  });

  it('completes with the exact owner journal, keeps the guard and enqueues the receipt once', async () => {
    const f = fixture('AWAITING_LEDGER_REPLY');
    expect(await f.consume(ledger)).toBe(true);
    expect(await f.consume(ledger)).toBe(true);
    expect(f.payment.status).toBe('SUCCEEDED');
    expect(f.tx.releaseGuard).not.toHaveBeenCalled();
    expect(f.tx.append.mock.calls.map(([event]) => event.eventType)).toEqual([
      'banking.payment.captured.v1',
      'banking.email.receipt-requested.v1',
    ]);
  });

  it('quarantines a matching journal when Account cannot prove capture', async () => {
    const f = fixture('AWAITING_LEDGER_REPLY');
    f.inquire.mockImplementation(async (_id, step) =>
      step === 'POST_LEDGER' ? testCaptureJournal(f.payment, journalId) : null,
    );
    expect(await f.consume(ledger)).toBe(false);
    expect(f.tx.quarantine).toHaveBeenCalled();
    expect(f.tx.savePayment).not.toHaveBeenCalled();
    expect(f.tx.releaseGuard).not.toHaveBeenCalled();
  });

  it('quarantines a journal with the wrong debit owner', async () => {
    const f = fixture('AWAITING_LEDGER_REPLY');
    const journal = testCaptureJournal(f.payment, journalId);
    f.inquire.mockResolvedValueOnce({
      ...journal,
      entries: [
        { accountId: commandId, amountVnd: -100n },
        { accountId: replyId, amountVnd: 100n },
      ],
    });
    expect(await f.consume(ledger)).toBe(false);
    expect(f.payment.status).toBe('PROCESSING');
    expect(f.tx.receive).not.toHaveBeenCalled();
    expect(f.tx.quarantine).toHaveBeenCalled();
  });

  it('requires an active command and rejects incorrect topic or key', async () => {
    const f = fixture('AWAITING_LEDGER_REPLY', { active: false });
    await f.consume(ledger);
    expect(f.tx.receive).not.toHaveBeenCalled();
    expect(f.tx.append).not.toHaveBeenCalled();
    expect(() =>
      f.consumer.handleReply(ledger, { key: commandId, topic: SAGA_COMMAND_TOPICS.LEDGER_REPLIES }),
    ).toThrow();
    expect(() =>
      f.consumer.handleReply(ledger, { key: id, topic: SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES }),
    ).toThrow();
  });

  it('cannot finish a release when University accepted', async () => {
    const f = fixture('AWAITING_RELEASE_REPLY', { accepted: true });
    expect(await f.consume(release)).toBe(false);
    expect(f.tx.releaseGuard).not.toHaveBeenCalled();
    expect(f.payment.status).toBe('PROCESSING');
  });

  it('finishes a verified released hold after bound University rejection', async () => {
    const f = fixture('AWAITING_RELEASE_REPLY');
    expect(await f.consume(release)).toBe(true);
    expect(f.payment.status).toBe('FAILED');
    expect(f.tx.releaseGuard).toHaveBeenCalledWith(id);
  });

  it('leaves the reply uncommitted when owner inquiry fails', async () => {
    const f = fixture('AWAITING_LEDGER_REPLY');
    f.inquire.mockRejectedValueOnce(Error('owner unavailable'));
    await expect(f.consume(ledger)).rejects.toThrow('owner unavailable');
    expect(f.transaction).not.toHaveBeenCalled();
  });
});
