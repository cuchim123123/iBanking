import { describe, expect, it, vi } from 'vitest';
import { FinalizePaymentHandler } from '../finalize-payment/finalize-payment.handler';
import { ReconcileTerminalsCommand } from './reconcile-terminals.command';
import { ReconcileTerminalsHandler } from './reconcile-terminals.handler';

describe('ReconcileTerminalsHandler', () => {
  it('tallies matched vs quarantined export results and records the audit summary', async () => {
    const paymentA = '11111111-1111-4111-8111-111111111111';
    const paymentB = '22222222-2222-4222-8222-222222222222';
    const fingerprint = 'b'.repeat(64);
    let recordedAudit: unknown;

    const finalize = new FinalizePaymentHandler({ finalize: vi.fn() }, 'bank-1');
    vi.spyOn(finalize, 'execute').mockImplementation(
      async (command) => command.result.paymentId === paymentA,
    );

    const handler = new ReconcileTerminalsHandler(
      {
        read: async () => ({
          items: [
            {
              outcome: 'ACCEPTED',
              bankId: 'bank-1',
              paymentId: paymentA,
              requestFingerprint: fingerprint,
              settlementId: '33333333-3333-4333-8333-333333333333',
              recordedAt: '2026-11-15T12:00:00.000Z',
            },
            {
              outcome: 'REJECTED',
              code: 'ALREADY_PAID',
              bankId: 'bank-1',
              paymentId: paymentB,
              requestFingerprint: fingerprint,
              recordedAt: '2026-11-15T12:00:01.000Z',
            },
          ],
          nextCursor: 'cursor-2',
        }),
      },
      finalize,
      {
        record: async (actor, cursor, summary) => {
          recordedAudit = { actor, cursor, summary };
        },
      },
    );

    const summary = await handler.execute(new ReconcileTerminalsCommand('ops-admin', 'cursor-1'));

    expect(summary).toEqual({
      matched: 1,
      quarantined: 1,
      nextCursor: 'cursor-2',
    });
    expect(recordedAudit).toEqual({
      actor: 'ops-admin',
      cursor: 'cursor-1',
      summary,
    });
  });
});
