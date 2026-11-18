import { describe, expect, it } from 'vitest';
import {
  captureFundsCommandPayloadSchema,
  captureFundsReplyPayloadSchema,
  postJournalCommandPayloadSchema,
  postJournalReplyPayloadSchema,
  releaseFundsCommandPayloadSchema,
  releaseFundsReplyPayloadSchema,
  reserveFundsCommandPayloadSchema,
  reserveFundsReplyPayloadSchema,
  SAGA_COMMAND_TOPICS,
  sagaCommandEnvelopeSchema,
  sagaReplyEnvelopeSchema,
} from './saga-commands';

describe('Saga Commands Contracts', () => {
  const sampleUuid = '01933df5-0000-7000-8000-000000000001';

  it('exposes well-defined topic names', () => {
    expect(SAGA_COMMAND_TOPICS.ACCOUNT_COMMANDS).toBe('banking.account.commands.v1');
    expect(SAGA_COMMAND_TOPICS.ACCOUNT_REPLIES).toBe('banking.account.replies.v1');
    expect(SAGA_COMMAND_TOPICS.LEDGER_COMMANDS).toBe('banking.ledger.commands.v1');
    expect(SAGA_COMMAND_TOPICS.LEDGER_REPLIES).toBe('banking.ledger.replies.v1');
  });

  it('validates ReserveFunds command and reply schemas', () => {
    const cmdPayload = reserveFundsCommandPayloadSchema.parse({
      accountId: sampleUuid,
      paymentId: sampleUuid,
      amountVnd: '5000000',
      ttlSeconds: 600,
    });
    expect(cmdPayload.amountVnd).toBe('5000000');

    const replyPayload = reserveFundsReplyPayloadSchema.parse({
      result: 'SUCCESS',
      reservationId: sampleUuid,
      resultingAvailableVnd: '15000000',
    });
    expect(replyPayload.result).toBe('SUCCESS');
  });

  it('validates CaptureFunds command and reply schemas', () => {
    const cmd = captureFundsCommandPayloadSchema.parse({
      paymentId: sampleUuid,
      amountVnd: '2000000',
    });
    expect(cmd.operationReference).toBe('SAGA_CAPTURE');

    const reply = captureFundsReplyPayloadSchema.parse({
      result: 'SUCCESS',
      capturedAmountVnd: '2000000',
      capturedAtIso: '2026-11-18T12:00:00.000000Z',
    });
    expect(reply.result).toBe('SUCCESS');
  });

  it('validates ReleaseFunds command and reply schemas', () => {
    const cmd = releaseFundsCommandPayloadSchema.parse({
      paymentId: sampleUuid,
      reason: 'UNIVERSITY_DECLINED',
    });
    expect(cmd.reason).toBe('UNIVERSITY_DECLINED');

    const reply = releaseFundsReplyPayloadSchema.parse({
      result: 'SUCCESS',
      releasedAtIso: '2026-11-18T12:00:00.000000Z',
    });
    expect(reply.result).toBe('SUCCESS');
  });

  it('validates PostJournal command and reply schemas', () => {
    const cmd = postJournalCommandPayloadSchema.parse({
      paymentId: sampleUuid,
      payerAccountId: sampleUuid,
      amountVnd: '3500000',
    });
    expect(cmd.amountVnd).toBe('3500000');

    const reply = postJournalReplyPayloadSchema.parse({
      result: 'SUCCESS',
      journalId: sampleUuid,
      postedAtIso: '2026-11-18T12:00:00.000000Z',
    });
    expect(reply.journalId).toBe(sampleUuid);
  });

  it('validates generic Command and Reply envelopes', () => {
    const envelope = sagaCommandEnvelopeSchema.parse({
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RESERVE',
      commandType: 'account.command.reserve-funds.v1',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { test: true },
    });
    expect(envelope.sagaStep).toBe('RESERVE');

    const replyEnvelope = sagaReplyEnvelopeSchema.parse({
      replyId: sampleUuid,
      commandId: sampleUuid,
      correlationId: sampleUuid,
      sagaId: sampleUuid,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'SUCCESS',
      timestamp: '2026-11-18T12:00:00.000000Z',
      payload: { result: 'SUCCESS' },
    });
    expect(replyEnvelope.status).toBe('SUCCESS');
  });
});
