import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts';
import {
  CqrsPaymentStatusRouter,
  CqrsPaymentTimelineRouter,
  type CqrsRouteConfig,
} from './projection/application/queries/cqrs-read-routers';
import { PaymentStatusHandler } from './projection/application/queries/payment-status.handler';
import { PaymentTimelineHandler } from './projection/application/queries/payment-timeline.handler';
import { AuthoritativeFallbackPaymentDao } from './projection/infrastructure/clients/authoritative-fallback-payment.dao';
import { SseBrokerService } from './events/infrastructure/sse-broker.service';
import { SseNotificationCoordinator } from './events/application/services/sse-notification.coordinator';
import { MongoPaymentProjectionRepository } from './projection/infrastructure/persistence/mongo-payment-projection.repository';
import type { PaymentClientPort } from './projection/application/ports/authoritative-read-client.port';
import type { PaymentStatusReadPort } from './projection/application/ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from './projection/application/ports/payment-timeline.dao.port';
import type {
  MongoReadService,
  PaymentHistoryCaseDocument,
} from './projection/infrastructure/persistence/mongo-read.service';
import { loadConfig } from '@ibanking/runtime/config';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

describe('History Projection Service - Distributed Failure Recovery & Resilience', () => {
  it('DF-12: Falls back to internal gRPC when MongoDB primary is down during payment status query', async () => {
    // 1. Simulate MongoDB experiencing an outage or primary failover (throws network error)
    const brokenMongoStatusDao: PaymentStatusReadPort = {
      find: vi.fn(async () => {
        throw new Error('MongoServerSelectionError: Server selection timed out after 2000 ms');
      }),
    };

    // 2. Authoritative Payment Service gRPC client is healthy
    const mockPaymentClient: PaymentClientPort = {
      getPayment: vi.fn(async (paymentId: string) => ({
        payment_id: paymentId,
        payer_id: PAYER_ID,
        account_id: '33333333-3333-4333-8333-333333333333',
        obligation_id: '44444444-4444-4444-8444-444444444444',
        student_id: 'SV123456',
        amount_vnd: '3500000',
        status: 'SUCCEEDED',
        failure_code: '',
        version: 5,
        created_at_iso: '2026-11-18T10:00:00.000Z',
        completed_at_iso: '2026-11-18T10:01:00.000Z',
        terms_version: '2026.1',
        recipient_email: 'student@example.test',
      })),
      getPaymentTimeline: vi.fn(),
    };

    const fallbackDao = new AuthoritativeFallbackPaymentDao(mockPaymentClient);

    const routeConfig: CqrsRouteConfig = {
      mode: 'read_with_watermark_fallback',
      readWatermarks: {
        isAvailable: () => true,
        findWatermark: vi.fn(async () => null),
      },
    };

    const router = new CqrsPaymentStatusRouter(brokenMongoStatusDao, fallbackDao, routeConfig);
    const handler = new PaymentStatusHandler(router);

    // 3. User requests payment status
    const status = await handler.execute(PAYER_ID, PAYMENT_ID);

    // 4. Assert graceful degradation: caller gets authoritative data with ZERO direct SQL!
    expect(status).not.toBeNull();
    expect(status?.paymentId).toBe(PAYMENT_ID);
    expect(status?.status).toBe('SUCCEEDED');
    expect(status?.amountVnd).toBe('3500000');
    expect(mockPaymentClient.getPayment).toHaveBeenCalledWith(PAYMENT_ID);
  });

  it('CQRS Read-Your-Writes: Falls back to gRPC when freshly created payment is not yet in MongoDB', async () => {
    // MongoDB returns null because Kafka projection worker has not caught up yet
    const laggingMongoTimelineDao: PaymentTimelineReadPort = {
      findTimeline: vi.fn(async () => null),
    };

    const mockPaymentClient: PaymentClientPort = {
      getPayment: vi.fn(async (paymentId: string) => ({
        payment_id: paymentId,
        payer_id: PAYER_ID,
        account_id: '33333333-3333-4333-8333-333333333333',
        obligation_id: '44444444-4444-4444-8444-444444444444',
        student_id: 'SV123456',
        amount_vnd: '1500000',
        status: 'PROCESSING',
        failure_code: '',
        version: 2,
        created_at_iso: '2026-11-18T10:00:00.000Z',
        completed_at_iso: '',
        terms_version: '2026.1',
        recipient_email: 'student@example.test',
      })),
      getPaymentTimeline: vi.fn(async (paymentId: string) => ({
        payment_id: paymentId,
        status: 'PROCESSING',
        steps: [
          {
            step_name: 'PAYMENT_INITIATED',
            status: 'EXECUTED',
            executed_at_iso: '2026-11-18T10:00:00.000Z',
          },
          {
            step_name: 'OTP_VERIFIED',
            status: 'EXECUTED',
            executed_at_iso: '2026-11-18T10:00:15.000Z',
          },
        ],
      })),
    };

    const fallbackDao = new AuthoritativeFallbackPaymentDao(mockPaymentClient);
    const routeConfig: CqrsRouteConfig = {
      mode: 'read_with_watermark_fallback',
      readWatermarks: {
        isAvailable: () => true,
        findWatermark: vi.fn(async () => ({ maxContiguousSeq: 0n, generation: 1 })),
      },
    };

    const router = new CqrsPaymentTimelineRouter(laggingMongoTimelineDao, fallbackDao, routeConfig);
    const handler = new PaymentTimelineHandler(router);

    const timeline = await handler.execute(PAYER_ID, PAYMENT_ID);

    expect(timeline).not.toBeNull();
    expect(timeline?.paymentId).toBe(PAYMENT_ID);
    expect(timeline?.status).toBe('PROCESSING');
    expect(timeline?.steps).toHaveLength(2);
    expect(timeline?.enrichmentSource).toBe('WRITE_DB_FALLBACK');
  });

  it('Idempotent Kafka Consumer Deduplication & Version Fencing', async () => {
    const memory = {
      cases: new Map<string, PaymentHistoryCaseDocument>(),
      processed: new Set<string>(),
      watermarks: new Map<string, Record<string, unknown>>(),
    };

    const mockDb = {
      collection: (name: string) => {
        if (name === 'processed_events') {
          return {
            findOne: vi.fn(async (q: { _id: string }) =>
              memory.processed.has(q._id) ? { _id: q._id } : null,
            ),
            insertOne: vi.fn(async (doc: { _id: string }) => {
              memory.processed.add(doc._id);
            }),
          };
        }
        if (name === 'payer_projection_watermarks') {
          return {
            findOne: vi.fn(async (q: { _id: string }) => memory.watermarks.get(q._id) ?? null),
            replaceOne: vi.fn(async (q: { _id: string }, doc: Record<string, unknown>) => {
              memory.watermarks.set(q._id, doc);
            }),
          };
        }
        if (name === 'payment_history_cases') {
          return {
            findOne: vi.fn(async (q: { _id: string }) => memory.cases.get(q._id) ?? null),
            replaceOne: vi.fn(async (q: { _id: string }, doc: unknown) => {
              memory.cases.set(q._id, {
                _id: q._id,
                ...(doc as object),
              } as unknown as PaymentHistoryCaseDocument);
            }),
          };
        }
        return { findOne: vi.fn(async () => null), replaceOne: vi.fn(async () => {}) };
      },
    };

    const mockMongo: Partial<MongoReadService> = {
      isConfigured: () => true,
      withTransaction: vi.fn(async (work) =>
        work({} as unknown as never, mockDb as unknown as never),
      ),
    };

    const repo = new MongoPaymentProjectionRepository(mockMongo as MongoReadService);

    // Event 1: Payment Succeeded (Version 3)
    const succeededEvent = {
      eventId: 'evt-succeeded',
      schemaVersion: 1 as const,
      aggregateType: 'Payment' as const,
      aggregateId: PAYMENT_ID,
      aggregateVersion: 3,
      payerId: PAYER_ID,
      payerSeq: '3',
      occurredAtUs: '2026-11-18T10:02:00.000000Z',
      eventType: 'banking.payment.captured.v1' as const,
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        accountId: 'acc-1',
        obligationId: 'ob-1',
        amountVnd: '1000000',
        recipientEmail: 'p@test.com',
        journalId: 'j-1',
        completedAt: '2026-11-18T10:02:00.000000Z',
      },
    };

    await repo.applyEvent(succeededEvent, {
      eventId: 'evt-succeeded',
      paymentId: PAYMENT_ID,
      payerId: PAYER_ID,
      stepType: 'PAYMENT_SUCCEEDED',
      title: 'Payment completed',
      detail: 'Captured',
      occurredAtIso: '2026-11-18T10:02:00.000000Z',
      aggregateVersion: 3,
    });

    const caseDoc = memory.cases.get(PAYMENT_ID);
    expect(caseDoc).toBeDefined();
    if (!caseDoc) throw new Error('caseDoc is undefined');
    expect(caseDoc.status).toBe('SUCCEEDED');
    expect(caseDoc._sources.lastPaymentVersion).toBe(3);

    // Event 2: Delayed/Out-of-order Hold-Placed event (Version 2) arrives AFTER Succeeded
    const delayedHoldEvent = {
      eventId: 'evt-delayed-hold',
      schemaVersion: 1 as const,
      aggregateType: 'Payment' as const,
      aggregateId: PAYMENT_ID,
      aggregateVersion: 2, // Older than 3!
      payerId: PAYER_ID,
      payerSeq: '2',
      occurredAtUs: '2026-11-18T10:01:00.000000Z',
      eventType: 'banking.payment.hold-placed.v1' as const,
      payload: {
        paymentId: PAYMENT_ID,
        payerId: PAYER_ID,
        obligationId: 'ob-1',
        amountVnd: '1000000',
        status: 'AWAITING_UNIVERSITY' as const,
        acceptUntil: '2026-11-18T10:15:00.000000Z',
      },
    };

    await repo.applyEvent(delayedHoldEvent, {
      eventId: 'evt-delayed-hold',
      paymentId: PAYMENT_ID,
      payerId: PAYER_ID,
      stepType: 'HOLD_PLACED',
      title: 'Funds reserved',
      detail: 'Reserved',
      occurredAtIso: '2026-11-18T10:01:00.000000Z',
      aggregateVersion: 2,
    });

    // Invariant Assert: Delayed older event did NOT overwrite final SUCCEEDED state!
    const caseAfterDelayed = memory.cases.get(PAYMENT_ID);
    expect(caseAfterDelayed).toBeDefined();
    if (!caseAfterDelayed) throw new Error('caseAfterDelayed is undefined');
    expect(caseAfterDelayed.status).toBe('SUCCEEDED');
    expect(caseAfterDelayed._sources.lastPaymentVersion).toBe(3);
    // But timeline step was safely merged and sorted chronologically
    expect(caseAfterDelayed.timeline).toHaveLength(2);
    expect(caseAfterDelayed.timeline[0]?.stepType).toBe('HOLD_PLACED');
    expect(caseAfterDelayed.timeline[1]?.stepType).toBe('PAYMENT_SUCCEEDED');
  });

  it('SSE Catch-up with Last-Event-ID transitions seamlessly to Live Stream without event loss', async () => {
    const config = loadConfig('history-projection', {
      JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
    });
    const broker = new SseBrokerService(config);

    const missedEvents: SseServerEvent[] = [
      {
        id: '11',
        event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
        data: {
          paymentId: PAYMENT_ID,
          invoiceId: 'ob-1',
          status: 'PROCESSING',
          deliveryStatus: 'ACCEPTED_BY_SMTP',
          amountVnd: '1000000',
          payerSeq: '11',
        },
      },
    ];

    const mockCatchupDao = {
      loadCatchup: vi.fn(async () => ({
        lastSeq: '11',
        events: missedEvents,
      })),
      loadAuthoritativeSnapshotForEvent: vi.fn(async () => []),
    };

    const coordinator = new SseNotificationCoordinator(broker, mockCatchupDao as unknown as never, {
      enabled: true,
      catchupLimit: 50,
      initialKafkaReady: true,
    });

    const receivedFrames: SseServerEvent[] = [];
    const clientSink = {
      writeEvent: (e: SseServerEvent) => receivedFrames.push(e),
      close: vi.fn(),
    };

    // Client connects with Last-Event-ID: 10
    const streamResult = await coordinator.openStream(PAYER_ID, '10', clientSink);
    expect(streamResult.ok).toBe(true);

    // Initial frames: READY then missed event 11
    expect(receivedFrames[0].event).toBe(SSE_EVENT_NAMES.READY);
    expect(receivedFrames[1].id).toBe('11');

    // Now live Kafka event arrives (seq 12)
    broker.publishToPayer(PAYER_ID, {
      id: '12',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '10000000',
        availableBalanceVnd: '9000000',
        payerSeq: '12',
        updatedAt: '2026-11-18T10:05:00.000Z',
      },
    });

    expect(receivedFrames).toHaveLength(3);
    expect(receivedFrames[2].id).toBe('12');
    expect(receivedFrames[2].event).toBe(SSE_EVENT_NAMES.BALANCE_UPDATED);
  });
});
