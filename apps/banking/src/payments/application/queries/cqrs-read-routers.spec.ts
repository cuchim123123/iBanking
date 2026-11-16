import { describe, expect, it, vi } from 'vitest';
import type { PaymentStatusView } from '../ports/dao/payment-status.dao.port';
import type {
  ReadModelObservabilityPort,
  ReadModelSource,
} from '../ports/dao/read-model-watermark.port';
import {
  CqrsPaymentHistoryRouter,
  CqrsPaymentStatusRouter,
  type CqrsRouteConfig,
} from './cqrs-read-routers';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';

function statusFixture(status: PaymentStatusView['status']): PaymentStatusView {
  return {
    paymentId: PAYMENT_ID,
    invoiceId: INVOICE_ID,
    amountVnd: '800000',
    status,
    deliveryStatus: 'ACCEPTED_BY_SMTP',
    otpExpiresAt: new Date('2026-11-16T01:05:00.000Z'),
    createdAt: new Date('2026-11-16T01:00:00.000Z'),
  };
}

function makeObservability(): {
  routes: Array<{ query: string; source: ReadModelSource; reason?: string }>;
  drifts: Array<{ query: string; payerId: string; detail: string }>;
  port: ReadModelObservabilityPort;
} {
  const routes: Array<{ query: string; source: ReadModelSource; reason?: string }> = [];
  const drifts: Array<{ query: string; payerId: string; detail: string }> = [];
  return {
    routes,
    drifts,
    port: {
      recordReadRoute: (query, source, reason) => routes.push({ query, source, reason }),
      recordShadowDrift: (query, payerId, detail) => drifts.push({ query, payerId, detail }),
    },
  };
}

describe('CQRS read routers', () => {
  it('routes to write DB in write mode without calling read DB', async () => {
    const obs = makeObservability();
    const readFind = vi.fn();
    const writeFind = vi.fn().mockResolvedValue(statusFixture('PROCESSING'));
    const config: CqrsRouteConfig = {
      mode: 'write',
      writeWatermarks: { findLastSeq: vi.fn() },
      readWatermarks: { isAvailable: () => false, findWatermark: vi.fn() },
      observability: obs.port,
    };

    const router = new CqrsPaymentStatusRouter({ find: writeFind }, { find: readFind }, config);
    const result = await router.find(PAYER_ID, PAYMENT_ID);

    expect(result?.status).toBe('PROCESSING');
    expect(readFind).not.toHaveBeenCalled();
    expect(obs.routes).toEqual([{ query: 'status', source: 'write-configured' }]);
  });

  it('compares read vs write in shadow mode only when read watermark reached write seq', async () => {
    const obs = makeObservability();
    const readFind = vi.fn().mockResolvedValue(statusFixture('PROCESSING'));
    const writeFind = vi.fn().mockResolvedValue(statusFixture('SUCCEEDED'));

    const laggedRouter = new CqrsPaymentStatusRouter(
      { find: writeFind },
      { find: readFind },
      {
        mode: 'shadow',
        writeWatermarks: { findLastSeq: async () => 5n },
        readWatermarks: {
          isAvailable: () => true,
          findWatermark: async () => ({ maxContiguousSeq: 4n, generation: 1 }),
        },
        observability: obs.port,
      },
    );

    const lagged = await laggedRouter.find(PAYER_ID, PAYMENT_ID);
    expect(lagged?.status).toBe('SUCCEEDED');
    expect(readFind).not.toHaveBeenCalled();
    expect(obs.drifts).toHaveLength(0);

    const caughtUpRouter = new CqrsPaymentStatusRouter(
      { find: writeFind },
      { find: readFind },
      {
        mode: 'shadow',
        writeWatermarks: { findLastSeq: async () => 5n },
        readWatermarks: {
          isAvailable: () => true,
          findWatermark: async () => ({ maxContiguousSeq: 5n, generation: 1 }),
        },
        observability: obs.port,
      },
    );

    const caughtUp = await caughtUpRouter.find(PAYER_ID, PAYMENT_ID);
    expect(caughtUp?.status).toBe('SUCCEEDED');
    expect(readFind).toHaveBeenCalledTimes(1);
    expect(obs.drifts).toHaveLength(1);
    expect(obs.drifts[0]?.detail).toContain('Parity mismatch');
  });

  it('serves from read DB when caught up and falls back to write DB on watermark lag or outage', async () => {
    const obs = makeObservability();
    const writeList = vi.fn().mockResolvedValue([
      {
        paymentId: PAYMENT_ID,
        invoiceId: INVOICE_ID,
        amountVnd: '800000',
        status: 'SUCCEEDED',
        postedAt: '2026-11-16T01:02:00.000001Z',
      },
    ]);
    const readList = vi
      .fn()
      .mockResolvedValueOnce([
        {
          paymentId: PAYMENT_ID,
          invoiceId: INVOICE_ID,
          amountVnd: '800000',
          status: 'SUCCEEDED',
          postedAt: '2026-11-16T01:02:00.000001Z',
        },
      ])
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    let currentReadSeq = 3n;
    const router = new CqrsPaymentHistoryRouter(
      { list: writeList },
      { list: readList },
      {
        mode: 'read_with_watermark_fallback',
        writeWatermarks: { findLastSeq: async () => 3n },
        readWatermarks: {
          isAvailable: () => true,
          findWatermark: async () => ({ maxContiguousSeq: currentReadSeq, generation: 1 }),
        },
        observability: obs.port,
      },
    );

    const fromReadDb = await router.list(PAYER_ID, null, 20);
    expect(fromReadDb).toHaveLength(1);
    expect(writeList).not.toHaveBeenCalled();

    currentReadSeq = 2n;
    const laggedFallback = await router.list(PAYER_ID, null, 20);
    expect(laggedFallback).toHaveLength(1);
    expect(writeList).toHaveBeenCalledTimes(1);

    currentReadSeq = 3n;
    const errorFallback = await router.list(PAYER_ID, null, 20);
    expect(errorFallback).toHaveLength(1);
    expect(writeList).toHaveBeenCalledTimes(2);

    expect(obs.routes.map((entry) => entry.source)).toEqual([
      'read-db',
      'write-fallback',
      'write-fallback',
    ]);
  });
});
