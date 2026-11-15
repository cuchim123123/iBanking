import { describe, expect, it, vi } from 'vitest';
import { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import { ResolvePaymentCommand } from './resolve-payment.command';
import { ResolvePaymentHandler } from './resolve-payment.handler';

const dispatch = {
  paymentId: '11111111-1111-4111-8111-111111111111',
  payload: '{}',
  requestFingerprint: 'a'.repeat(64),
  acceptUntil: new Date('2026-11-15T12:00:00.000Z'),
};

describe('ResolvePaymentHandler', () => {
  it('completes immediately when dispatch is no longer permitted', async () => {
    let contactedUniversity = false;
    const finalize = new FinalizePaymentHandler({ finalize: vi.fn() }, 'bank-1');
    const handler = new ResolvePaymentHandler(
      { permitDispatch: async () => null },
      {
        lookupObligation: async () => ({ kind: 'unavailable' }),
        resolve: async () => {
          contactedUniversity = true;
          return { result: null };
        },
      },
      finalize,
    );

    await expect(handler.execute(new ResolvePaymentCommand(dispatch.paymentId))).resolves.toBe(
      'done',
    );
    expect(contactedUniversity).toBe(false);
  });

  it('returns retryAfterMs or waiting when university has no terminal outcome yet', async () => {
    const finalize = new FinalizePaymentHandler({ finalize: vi.fn() }, 'bank-1');

    const throttled = new ResolvePaymentHandler(
      { permitDispatch: async () => dispatch },
      {
        lookupObligation: async () => ({ kind: 'unavailable' }),
        resolve: async () => ({
          result: {
            outcome: 'QUEUED',
            bankId: 'bank-1',
            paymentId: dispatch.paymentId,
            requestFingerprint: dispatch.requestFingerprint,
            acceptUntil: dispatch.acceptUntil.toISOString(),
          },
          retryAfterMs: 1500,
        }),
      },
      finalize,
    );
    await expect(throttled.execute(new ResolvePaymentCommand(dispatch.paymentId))).resolves.toEqual(
      {
        retryAfterMs: 1500,
      },
    );

    const stillWaiting = new ResolvePaymentHandler(
      { permitDispatch: async () => dispatch },
      {
        lookupObligation: async () => ({ kind: 'unavailable' }),
        resolve: async () => ({ result: null }),
      },
      finalize,
    );
    await expect(stillWaiting.execute(new ResolvePaymentCommand(dispatch.paymentId))).resolves.toBe(
      'waiting',
    );
  });

  it('finalizes matching terminal inquiry outcomes and throws when finalized evidence conflicts', async () => {
    const terminalOutcome = {
      outcome: 'ACCEPTED' as const,
      bankId: 'bank-1',
      paymentId: dispatch.paymentId,
      requestFingerprint: dispatch.requestFingerprint,
      settlementId: '22222222-2222-4222-8222-222222222222',
      recordedAt: '2026-11-15T12:00:01.000Z',
    };
    let capturedEvidence: unknown;

    const finalizeAccept = new FinalizePaymentHandler({ finalize: vi.fn() }, 'bank-1');
    vi.spyOn(finalizeAccept, 'execute').mockImplementation(async (command) => {
      capturedEvidence = command.evidence;
      return true;
    });

    const matching = new ResolvePaymentHandler(
      { permitDispatch: async () => dispatch },
      {
        lookupObligation: async () => ({ kind: 'unavailable' }),
        resolve: async () => ({ result: terminalOutcome }),
      },
      finalizeAccept,
    );
    await expect(matching.execute(new ResolvePaymentCommand(dispatch.paymentId))).resolves.toBe(
      'done',
    );
    expect(capturedEvidence).toEqual({ source: 'INQUIRY', expectedPaymentId: dispatch.paymentId });

    const finalizeReject = new FinalizePaymentHandler({ finalize: vi.fn() }, 'bank-1');
    vi.spyOn(finalizeReject, 'execute').mockResolvedValue(false);

    const conflicting = new ResolvePaymentHandler(
      { permitDispatch: async () => dispatch },
      {
        lookupObligation: async () => ({ kind: 'unavailable' }),
        resolve: async () => ({ result: terminalOutcome }),
      },
      finalizeReject,
    );
    await expect(
      conflicting.execute(new ResolvePaymentCommand(dispatch.paymentId)),
    ).rejects.toThrow('University evidence conflicts with payment');
  });
});
