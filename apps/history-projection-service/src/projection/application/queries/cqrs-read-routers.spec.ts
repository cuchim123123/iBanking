import { describe, expect, it, vi } from 'vitest';
import {
  CqrsPaymentStatusRouter,
  CqrsPaymentTimelineRouter,
  type CqrsRouteConfig,
} from './cqrs-read-routers';
import type { PaymentStatusReadPort, PaymentStatusView } from '../ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../ports/payment-timeline.dao.port';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

describe('CqrsReadRouters', () => {
  it('returns MongoDB read model when found', async () => {
    const mongoStatus: PaymentStatusView = {
      paymentId: PAYMENT_ID,
      invoiceId: 'inv-1',
      amountVnd: '1000000',
      status: 'PROCESSING',
      createdAt: new Date(),
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      otpExpiresAt: new Date(Date.now() + 300_000),
    };

    const mockReadDao: PaymentStatusReadPort = {
      find: vi.fn(async () => mongoStatus),
    };
    const mockFallbackDao: PaymentStatusReadPort = {
      find: vi.fn(),
    };

    const config: CqrsRouteConfig = {
      mode: 'read_with_watermark_fallback',
      readWatermarks: {
        isAvailable: () => true,
        findWatermark: vi.fn(async () => ({ maxContiguousSeq: 10n, generation: 1 })),
      },
    };

    const router = new CqrsPaymentStatusRouter(mockReadDao, mockFallbackDao, config);
    const result = await router.find(PAYER_ID, PAYMENT_ID);

    expect(result).toBe(mongoStatus);
    expect(mockReadDao.find).toHaveBeenCalledWith(PAYER_ID, PAYMENT_ID);
    expect(mockFallbackDao.find).not.toHaveBeenCalled();
  });

  it('falls back to gRPC when MongoDB document is not yet found (projection lag)', async () => {
    const fallbackStatus: PaymentStatusView = {
      paymentId: PAYMENT_ID,
      invoiceId: 'inv-1',
      amountVnd: '1000000',
      status: 'PROCESSING',
      createdAt: new Date(),
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      otpExpiresAt: new Date(Date.now() + 300_000),
    };

    const mockReadDao: PaymentStatusReadPort = {
      find: vi.fn(async () => null),
    };
    const mockFallbackDao: PaymentStatusReadPort = {
      find: vi.fn(async () => fallbackStatus),
    };

    const config: CqrsRouteConfig = {
      mode: 'read_with_watermark_fallback',
      readWatermarks: {
        isAvailable: () => true,
        findWatermark: vi.fn(async () => ({ maxContiguousSeq: 5n, generation: 1 })),
      },
    };

    const router = new CqrsPaymentStatusRouter(mockReadDao, mockFallbackDao, config);
    const result = await router.find(PAYER_ID, PAYMENT_ID);

    expect(result).toBe(fallbackStatus);
    expect(mockReadDao.find).toHaveBeenCalledWith(PAYER_ID, PAYMENT_ID);
    expect(mockFallbackDao.find).toHaveBeenCalledWith(PAYER_ID, PAYMENT_ID);
  });

  it('falls back to gRPC when MongoDB encounters a connection error (outage resilience)', async () => {
    const fallbackTimeline = {
      paymentId: PAYMENT_ID,
      invoiceId: 'inv-1',
      amountVnd: '1000000',
      status: 'SUCCEEDED' as const,
      deliveryStatus: 'ACCEPTED_BY_SMTP' as const,
      receiptStatus: 'QUEUED' as const,
      steps: [],
    };

    const mockReadDao: PaymentTimelineReadPort = {
      findTimeline: vi.fn(async () => {
        throw new Error('Mongo connection refused');
      }),
    };
    const mockFallbackDao: PaymentTimelineReadPort = {
      findTimeline: vi.fn(async () => fallbackTimeline),
    };

    const config: CqrsRouteConfig = {
      mode: 'read_with_watermark_fallback',
      readWatermarks: {
        isAvailable: () => true,
        findWatermark: vi.fn(async () => null),
      },
    };

    const router = new CqrsPaymentTimelineRouter(mockReadDao, mockFallbackDao, config);
    const result = await router.findTimeline(PAYER_ID, PAYMENT_ID);

    expect(result).toBe(fallbackTimeline);
    expect(mockFallbackDao.findTimeline).toHaveBeenCalledWith(PAYER_ID, PAYMENT_ID);
  });

  it('honors authoritative_fallback_only strategy and records observability route telemetry', async () => {
    const fallbackStatus: PaymentStatusView = {
      paymentId: PAYMENT_ID,
      invoiceId: 'inv-1',
      amountVnd: '1000000',
      status: 'SUCCEEDED',
      createdAt: new Date(),
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      otpExpiresAt: new Date(Date.now() + 300_000),
    };
    const mockReadDao: PaymentStatusReadPort = { find: vi.fn() };
    const mockFallbackDao: PaymentStatusReadPort = { find: vi.fn(async () => fallbackStatus) };
    const recordReadRoute = vi.fn();

    const router = new CqrsPaymentStatusRouter(mockReadDao, mockFallbackDao, {
      mode: 'authoritative_fallback_only',
      readWatermarks: { isAvailable: () => true, findWatermark: vi.fn() },
      observability: { recordReadRoute, recordShadowDrift: vi.fn() },
    });

    const result = await router.find(PAYER_ID, PAYMENT_ID);
    expect(result).toBe(fallbackStatus);
    expect(mockReadDao.find).not.toHaveBeenCalled();
    expect(recordReadRoute).toHaveBeenCalledWith(
      'status',
      'authoritative-grpc-fallback',
      'authoritative_fallback_only',
    );
  });
});
