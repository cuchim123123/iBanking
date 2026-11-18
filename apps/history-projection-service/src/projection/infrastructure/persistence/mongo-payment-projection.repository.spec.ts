import { describe, expect, it, vi } from 'vitest';
import type { ConsolidatedProjectionEvent } from '@ibanking/contracts';
import { MongoPaymentProjectionRepository } from './mongo-payment-projection.repository';
import type { MongoReadService, PaymentHistoryCaseDocument } from './mongo-read.service';
import type { ProjectedTimelineStep } from '../../application/ports/payment-projection-store.port';

describe('MongoPaymentProjectionRepository', () => {
  it('projects banking.payment.initiated.v1 and advances watermark', async () => {
    const memory = {
      cases: new Map<string, PaymentHistoryCaseDocument>(),
      processed: new Set<string>(),
      watermarks: new Map<
        string,
        { maxContiguousSeq: unknown; bufferedSeqs: unknown[]; generation: number }
      >(),
    };

    const mockDb = {
      collection: (name: string) => {
        if (name === 'processed_events') {
          return {
            findOne: vi.fn(async (query: { _id: string }) =>
              memory.processed.has(query._id) ? { _id: query._id } : null,
            ),
            insertOne: vi.fn(async (doc: { _id: string }) => {
              memory.processed.add(doc._id);
            }),
          };
        }
        if (name === 'payer_projection_watermarks') {
          return {
            findOne: vi.fn(
              async (query: { _id: string }) => memory.watermarks.get(query._id) ?? null,
            ),
            replaceOne: vi.fn(async (query: { _id: string }, doc: unknown) => {
              memory.watermarks.set(
                query._id,
                doc as { maxContiguousSeq: unknown; bufferedSeqs: unknown[]; generation: number },
              );
            }),
          };
        }
        if (name === 'payment_history_cases') {
          return {
            findOne: vi.fn(async (query: { _id: string }) => memory.cases.get(query._id) ?? null),
            replaceOne: vi.fn(async (query: { _id: string }, doc: unknown) => {
              memory.cases.set(query._id, {
                _id: query._id,
                ...(doc as object),
              } as unknown as PaymentHistoryCaseDocument);
            }),
          };
        }
        return {
          findOne: vi.fn(async () => null),
          replaceOne: vi.fn(async () => {}),
        };
      },
    };

    const mockMongoRead: Partial<MongoReadService> = {
      isConfigured: () => true,
      withTransaction: vi.fn(async (work) =>
        work({} as unknown as never, mockDb as unknown as never),
      ),
    };

    const repo = new MongoPaymentProjectionRepository(mockMongoRead as MongoReadService);

    const event: ConsolidatedProjectionEvent = {
      eventId: '11111111-1111-4111-8111-111111111111',
      schemaVersion: 1,
      aggregateType: 'Payment',
      aggregateId: '22222222-2222-4222-8222-222222222222',
      aggregateVersion: 1,
      payerId: '33333333-3333-4333-8333-333333333333',
      payerSeq: '1',
      occurredAtUs: '2026-11-18T10:00:00.000000Z',
      eventType: 'banking.payment.initiated.v1',
      payload: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        payerId: '33333333-3333-4333-8333-333333333333',
        accountId: '44444444-4444-4444-8444-444444444444',
        obligationId: '55555555-5555-4555-8555-555555555555',
        obligationVersion: 'v1',
        amountVnd: '2000000',
        recipientEmail: 'payer@example.test',
        termsVersion: '2026.1',
        otpDeliveryStatus: 'REQUESTED',
        status: 'PENDING_OTP',
        otpExpiresAt: '2026-11-18T10:05:00.000000Z',
        createdAt: '2026-11-18T10:00:00.000000Z',
      },
    };

    const step: ProjectedTimelineStep = {
      eventId: event.eventId,
      paymentId: '22222222-2222-4222-8222-222222222222',
      payerId: event.payerId,
      stepType: 'PAYMENT_INITIATED',
      title: 'Payment initiated',
      detail: 'OTP issued',
      occurredAtIso: '2026-11-18T10:00:00.000000Z',
      aggregateVersion: 1,
    };

    const result = await repo.applyEvent(event, step);
    expect(result.applied).toBe(true);
    expect(result.maxContiguousSeq).toBe(1n);

    const saved = memory.cases.get('22222222-2222-4222-8222-222222222222');
    expect(saved).toBeDefined();
    expect(saved?.status).toBe('PENDING_OTP');
    expect(saved?.timeline).toHaveLength(1);

    // Replay same event -> deduplicated
    const replayResult = await repo.applyEvent(event, step);
    expect(replayResult.applied).toBe(false);
  });
});
