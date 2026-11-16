import { describe, expect, it } from 'vitest';
import { TerminalExportHandler } from './terminal-export.handler';

const sampleResult = (paymentId: string) => ({
  outcome: 'ACCEPTED' as const,
  bankId: 'bank-1',
  paymentId,
  requestFingerprint: 'd'.repeat(64),
  settlementId: '44444444-4444-4444-8444-444444444444',
  recordedAt: '2026-11-15T11:00:00.000Z',
});

describe('TerminalExportHandler', () => {
  it('anchors an initial export using upperBound and computes nextPosition when truncated', async () => {
    let seenPosition: unknown;
    let seenLimit = 0;

    const handler = new TerminalExportHandler({
      upperBound: async () => '50',
      page: async (_bankId, position, limit) => {
        seenPosition = position;
        seenLimit = limit;
        return [
          { position: '10', result: sampleResult('11111111-1111-4111-8111-111111111111') },
          { position: '25', result: sampleResult('22222222-2222-4222-8222-222222222222') },
          { position: '40', result: sampleResult('33333333-3333-4333-8333-333333333333') },
        ];
      },
    });

    const page = await handler.execute('bank-1', null, 2);

    expect(seenPosition).toEqual({ upper: '50', after: '0' });
    expect(seenLimit).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(page.nextPosition).toEqual({ upper: '50', after: '25' });
  });

  it('reuses caller cursor without calling upperBound and returns null nextPosition on last page', async () => {
    let upperBoundCalled = false;

    const handler = new TerminalExportHandler({
      upperBound: async () => {
        upperBoundCalled = true;
        return '99';
      },
      page: async () => [
        { position: '40', result: sampleResult('33333333-3333-4333-8333-333333333333') },
      ],
    });

    const page = await handler.execute('bank-1', { upper: '50', after: '25' }, 10);

    expect(upperBoundCalled).toBe(false);
    expect(page.items).toHaveLength(1);
    expect(page.nextPosition).toBeNull();
  });
});
