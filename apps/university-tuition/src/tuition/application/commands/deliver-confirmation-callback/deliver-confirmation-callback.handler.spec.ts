import { describe, expect, it } from 'vitest';
import { DeliverConfirmationCallbackCommand } from './deliver-confirmation-callback.command';
import { DeliverConfirmationCallbackHandler } from './deliver-confirmation-callback.handler';

describe('DeliverConfirmationCallbackHandler', () => {
  it('delivers the pending terminal callback payload', async () => {
    const message = {
      eventId: '11111111-1111-4111-8111-111111111111',
      result: {
        outcome: 'CLOSED' as const,
        code: 'ACCEPTANCE_WINDOW_ELAPSED' as const,
        bankId: 'bank-1',
        paymentId: '22222222-2222-4222-8222-222222222222',
        requestFingerprint: 'c'.repeat(64),
        recordedAt: '2026-11-15T12:05:00.000Z',
      },
    };
    let delivered: unknown;

    const handler = new DeliverConfirmationCallbackHandler(
      { loadPendingCallback: async () => message },
      {
        deliver: async (payload) => {
          delivered = payload;
        },
      },
    );

    await expect(
      handler.execute(new DeliverConfirmationCallbackCommand(message.result.paymentId)),
    ).resolves.toBe('done');
    expect(delivered).toEqual(message);
  });

  it('throws when callback work has no durable terminal result', async () => {
    const handler = new DeliverConfirmationCallbackHandler(
      { loadPendingCallback: async () => null },
      { deliver: async () => undefined },
    );

    await expect(
      handler.execute(
        new DeliverConfirmationCallbackCommand('22222222-2222-4222-8222-222222222222'),
      ),
    ).rejects.toThrow('Callback work has no durable result');
  });
});
