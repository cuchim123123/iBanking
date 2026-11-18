import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts';
import { SseNotificationCoordinator } from './sse-notification.coordinator';
import type {
  SseCatchupReadPort,
  SseCatchupResult,
  SseRegistration,
  SseStreamPublisherPort,
} from '../ports/sse-stream.port';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';

describe('SseNotificationCoordinator', () => {
  it('opens stream, writes ready event, missed events, and completes catchup', async () => {
    const writtenEvents: SseServerEvent[] = [];
    let finishedCatchupSeq = '';

    const mockRegistration: SseRegistration = {
      connectionId: 'conn-1',
      finishCatchup: (seq) => {
        finishedCatchupSeq = seq;
      },
      close: vi.fn(),
    };

    const mockPublisher: SseStreamPublisherPort = {
      hasSubscribers: vi.fn(() => true),
      activePayerIds: vi.fn(() => [PAYER_ID]),
      minDeliveredSeqForPayer: vi.fn(() => '10'),
      canAccept: vi.fn(() => true),
      registerBuffering: vi.fn(() => mockRegistration),
      publishToPayer: vi.fn(() => 1),
    };

    const catchupEvent: SseServerEvent = {
      id: '5',
      event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
      data: {
        paymentId: '22222222-2222-4222-8222-222222222222',
        invoiceId: '33333333-3333-4333-8333-333333333333',
        status: 'PROCESSING',
        deliveryStatus: 'ACCEPTED_BY_SMTP',
        amountVnd: '1000000',
        payerSeq: '5',
      },
    };

    const mockCatchupReader: SseCatchupReadPort = {
      loadCatchup: vi.fn(async (): Promise<SseCatchupResult> => ({
        lastSeq: '10',
        events: [catchupEvent],
      })),
      loadAuthoritativeSnapshotForEvent: vi.fn(async () => []),
    };

    const coordinator = new SseNotificationCoordinator(mockPublisher, mockCatchupReader, {
      enabled: true,
      catchupLimit: 50,
      initialKafkaReady: true,
    });

    const sink = {
      writeEvent: (e: SseServerEvent) => writtenEvents.push(e),
      close: vi.fn(),
    };

    const result = await coordinator.openStream(PAYER_ID, '4', sink);
    expect(result.ok).toBe(true);
    expect(writtenEvents).toHaveLength(2);
    expect(writtenEvents[0].event).toBe(SSE_EVENT_NAMES.READY);
    expect(writtenEvents[1].event).toBe(SSE_EVENT_NAMES.PAYMENT_UPDATED);
    expect(finishedCatchupSeq).toBe('10');
  });

  it('rejects connection when publisher canAccept returns false', async () => {
    const mockPublisher: SseStreamPublisherPort = {
      hasSubscribers: vi.fn(() => false),
      activePayerIds: vi.fn(() => []),
      minDeliveredSeqForPayer: vi.fn(() => '0'),
      canAccept: vi.fn(() => false),
      registerBuffering: vi.fn(() => null),
      publishToPayer: vi.fn(() => 0),
    };
    const mockCatchupReader: SseCatchupReadPort = {
      loadCatchup: vi.fn(),
      loadAuthoritativeSnapshotForEvent: vi.fn(),
    };

    const coordinator = new SseNotificationCoordinator(mockPublisher, mockCatchupReader, {
      enabled: true,
      catchupLimit: 50,
    });

    const result = await coordinator.openStream(PAYER_ID, null, {
      writeEvent: vi.fn(),
      close: vi.fn(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('connection_limit');
    }
  });
});
