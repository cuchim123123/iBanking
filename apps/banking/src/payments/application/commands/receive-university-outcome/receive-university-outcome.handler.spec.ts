import { describe, expect, it, vi } from 'vitest';
import type { Callback } from '@ibanking/contracts/settlement';
import { FinalizePaymentCommand } from '../finalize-payment/finalize-payment.command';
import type { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import { ReceiveUniversityOutcomeCommand } from './receive-university-outcome.command';
import { ReceiveUniversityOutcomeHandler } from './receive-university-outcome.handler';

describe('ReceiveUniversityOutcomeHandler', () => {
  it('forwards callback result and CALLBACK event evidence to FinalizePaymentHandler', async () => {
    const callback: Callback = {
      eventId: 'd11d4fae-7dec-11d0-a765-00a0c91e6bf9',
      result: {
        outcome: 'CLOSED',
        bankId: 'BANK_TDTU',
        paymentId: 'a11d4fae-7dec-11d0-a765-00a0c91e6bf1',
        requestFingerprint: 'a'.repeat(64),
        recordedAt: '2026-11-15T08:15:00.000Z',
        code: 'ACCEPTANCE_WINDOW_ELAPSED',
      },
    };

    const execute = vi.fn<(command: FinalizePaymentCommand) => Promise<boolean>>(async () => true);
    const handler = new ReceiveUniversityOutcomeHandler({
      execute,
    } as unknown as FinalizePaymentHandler);

    await expect(handler.execute(new ReceiveUniversityOutcomeCommand(callback))).resolves.toBe(
      true,
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toEqual(
      new FinalizePaymentCommand(callback.result, {
        source: 'CALLBACK',
        eventId: callback.eventId,
      }),
    );
  });
});
