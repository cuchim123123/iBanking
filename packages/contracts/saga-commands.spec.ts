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

  const accountId = '01933df5-0000-7000-8000-000000000002';
  const journalId = '01933df5-0000-7000-8000-000000000003';
  const timestamp = '2026-11-18T12:00:00.000000Z';
  const ids = { commandId: sampleUuid, correlationId: sampleUuid, sagaId: sampleUuid, timestamp };
  const reserve = {
    ...ids,
    sagaStep: 'RESERVE',
    commandType: 'account.command.reserve-funds.v1',
    payload: { paymentId: sampleUuid, accountId, amountVnd: '100' },
  };
  const ledgerSuccess = {
    ...ids,
    replyId: sampleUuid,
    sagaStep: 'POST_LEDGER',
    replyType: 'ledger.reply.post-journal.v1',
    status: 'SUCCESS',
    code: 'COMMITTED',
    payload: { result: 'COMMITTED', journalId, postedAtIso: timestamp },
  };

  it.each([
    reserve,
    {
      ...ids,
      sagaStep: 'CAPTURE',
      commandType: 'account.command.capture-funds.v1',
      payload: { paymentId: sampleUuid, amountVnd: '100' },
    },
    {
      ...ids,
      sagaStep: 'RELEASE',
      commandType: 'account.command.release-funds.v1',
      payload: { paymentId: sampleUuid, reason: 'ALREADY_PAID' },
    },
    {
      ...ids,
      sagaStep: 'POST_LEDGER',
      commandType: 'ledger.command.post-journal.v1',
      payload: { paymentId: sampleUuid, payerAccountId: accountId, amountVnd: '100' },
    },
  ])('decodes a valid legacy $sagaStep command without inserting new fields', (command) => {
    expect(sagaCommandEnvelopeSchema.parse(command)).toEqual(command);
  });

  it.each([
    { ...reserve, sagaStep: 'RELEASE' },
    { ...reserve, correlationId: accountId },
    { ...reserve, sagaId: accountId },
    { ...reserve, timestamp: '2026-02-31T12:00:00.000000Z' },
    { ...reserve, payload: { ...reserve.payload, paymentId: accountId } },
    { ...reserve, payload: { ...reserve.payload, amountVnd: '9'.repeat(19) } },
    { ...reserve, payload: { ...reserve.payload, ttlSeconds: 0 } },
  ])('rejects incomplete or inconsistent commands', (command) => {
    expect(sagaCommandEnvelopeSchema.safeParse(command).success).toBe(false);
  });

  it('decodes expanded request identity and checks account and amount claims', () => {
    const identity = {
      payerAccountId: accountId,
      amountVnd: '100',
      partnerBankId: 'bank',
      obligationId: journalId,
      obligationVersion: '1',
    };
    const expanded = { ...reserve, payload: { ...reserve.payload, identity } };
    expect(sagaCommandEnvelopeSchema.parse(expanded)).toEqual(expanded);
    for (const change of [{ payerAccountId: sampleUuid }, { amountVnd: '99' }]) {
      expect(
        sagaCommandEnvelopeSchema.safeParse({
          ...expanded,
          payload: { ...reserve.payload, identity: { ...identity, ...change } },
        }).success,
      ).toBe(false);
    }
  });

  it.each([
    {
      ...ids,
      replyId: sampleUuid,
      sagaStep: 'RESERVE',
      replyType: 'account.reply.reserve-funds.v1',
      status: 'SUCCESS',
      code: 'ALREADY_RESERVED',
      payload: {
        result: 'ALREADY_RESERVED',
        reservationId: sampleUuid,
        resultingAvailableVnd: '0',
      },
    },
    {
      ...ids,
      replyId: sampleUuid,
      sagaStep: 'CAPTURE',
      replyType: 'account.reply.capture-funds.v1',
      status: 'SUCCESS',
      code: 'ALREADY_CAPTURED',
      payload: { result: 'ALREADY_CAPTURED', capturedAmountVnd: '100', capturedAtIso: timestamp },
    },
    {
      ...ids,
      replyId: sampleUuid,
      sagaStep: 'RELEASE',
      replyType: 'account.reply.release-funds.v1',
      status: 'SUCCESS',
      code: 'ALREADY_RELEASED',
      payload: { result: 'ALREADY_RELEASED', releasedAtIso: timestamp },
    },
    {
      ...ids,
      replyId: sampleUuid,
      sagaStep: 'RELEASE',
      replyType: 'account.reply.release-funds.v1',
      status: 'REJECTED',
      code: 'RESERVATION_NOT_FOUND',
      payload: { result: 'RESERVATION_NOT_FOUND', releasedAtIso: '' },
    },
    ledgerSuccess,
  ])('decodes a valid $sagaStep reply with status $status', (reply) => {
    expect(sagaReplyEnvelopeSchema.parse(reply)).toEqual(reply);
  });

  it.each([
    { ...ledgerSuccess, correlationId: accountId },
    { ...ledgerSuccess, sagaStep: 'RESERVE' },
    { ...ledgerSuccess, code: 'FAILED' },
    { ...ledgerSuccess, status: 'FAILED' },
    { ...ledgerSuccess, payload: {} },
    { ...ledgerSuccess, payload: { ...ledgerSuccess.payload, journalId: '' } },
    {
      ...ledgerSuccess,
      payload: { ...ledgerSuccess.payload, postedAtIso: '2026-14-18T12:00:00Z' },
    },
  ])('rejects inconsistent or incomplete ledger proof', (reply) => {
    expect(sagaReplyEnvelopeSchema.safeParse(reply).success).toBe(false);
  });

  it('retains optional participant proof and checks it against the captured amount', () => {
    const reply = {
      ...ids,
      replyId: sampleUuid,
      sagaStep: 'CAPTURE',
      replyType: 'account.reply.capture-funds.v1',
      status: 'SUCCESS',
      payload: {
        result: 'SUCCESS',
        capturedAmountVnd: '100',
        capturedAtIso: timestamp,
        proof: { payerAccountId: accountId, amountVnd: '100' },
      },
    };
    expect(sagaReplyEnvelopeSchema.parse(reply)).toEqual(reply);
    expect(
      sagaReplyEnvelopeSchema.safeParse({
        ...reply,
        payload: { ...reply.payload, capturedAmountVnd: '99' },
      }).success,
    ).toBe(false);
  });
});
