import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type BankingDomainEvent, type SseServerEvent } from '@ibanking/contracts';
import type {
  SseCatchupReadPort,
  SseEventSink,
  SseRegistration,
  SseStreamPublisherPort,
} from '../ports/sse-stream.port';
import { SseNotificationCoordinator } from './sse-notification.coordinator';

const PAYER_A = '11111111-1111-4111-8111-111111111111';
const PAYMENT_1 = '22222222-2222-4222-8222-222222222222';
const INVOICE_1 = '33333333-3333-4333-8333-333333333333';
const EVENT_1 = '44444444-4444-4444-8444-444444444444';

function makePublisher(overrides: Partial<SseStreamPublisherPort> = {}): SseStreamPublisherPort {
  return {
    hasSubscribers: vi.fn(() => true),
    activePayerIds: vi.fn(() => []),
    minDeliveredSeqForPayer: vi.fn(() => '0'),
    canAccept: vi.fn(() => true),
    registerBuffering: vi.fn(),
    publishToPayer: vi.fn(() => 1),
    ...overrides,
  };
}

function makeCatchup(overrides: Partial<SseCatchupReadPort> = {}): SseCatchupReadPort {
  return {
    loadCatchup: vi.fn(async () => ({ lastSeq: '0', events: [] })),
    loadAuthoritativeSnapshotForEvent: vi.fn(async () => []),
    ...overrides,
  };
}

function makeSink(): {
  sink: SseEventSink;
  events: SseServerEvent[];
  close: ReturnType<typeof vi.fn>;
} {
  const events: SseServerEvent[] = [];
  const close = vi.fn();
  return {
    sink: {
      writeEvent: (event) => events.push(event),
      close,
    },
    events,
    close,
  };
}

describe('SseNotificationCoordinator', () => {
  it('returns disabled when SSE is turned off', async () => {
    const coordinator = new SseNotificationCoordinator(makePublisher(), makeCatchup(), {
      enabled: false,
      catchupLimit: 100,
    });
    const { sink } = makeSink();

    await expect(coordinator.openStream(PAYER_A, null, sink)).resolves.toEqual({
      ok: false,
      reason: 'disabled',
    });
  });

  it('returns connection_limit when publisher rejects registration', async () => {
    const coordinator = new SseNotificationCoordinator(
      makePublisher({ registerBuffering: vi.fn(() => null) }),
      makeCatchup(),
      { enabled: true, catchupLimit: 100 },
    );
    const { sink } = makeSink();

    await expect(coordinator.openStream(PAYER_A, null, sink)).resolves.toEqual({
      ok: false,
      reason: 'connection_limit',
    });
  });

  it('emits stream.ready then catchup snapshots and flushes buffer with lastSeq', async () => {
    const finishCatchup = vi.fn();
    const registration: SseRegistration = {
      connectionId: 'conn-1',
      finishCatchup,
      close: vi.fn(),
    };
    const catchupEvent: SseServerEvent = {
      id: '15',
      event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
      data: {
        paymentId: PAYMENT_1,
        invoiceId: INVOICE_1,
        status: 'SUCCEEDED',
        deliveryStatus: 'ACCEPTED_BY_SMTP',
        amountVnd: '1000000',
        payerSeq: '15',
      },
    };
    const coordinator = new SseNotificationCoordinator(
      makePublisher({ registerBuffering: vi.fn(() => registration) }),
      makeCatchup({
        loadCatchup: vi.fn(async () => ({
          lastSeq: '15',
          events: [catchupEvent],
        })),
      }),
      { enabled: true, catchupLimit: 50, initialKafkaReady: true },
    );
    const { sink, events } = makeSink();

    const result = await coordinator.openStream(PAYER_A, '10', sink);

    expect(result.ok).toBe(true);
    expect(events[0]?.event).toBe(SSE_EVENT_NAMES.READY);
    expect(events[0]?.id).toBe('15');
    if (events[0]?.event === SSE_EVENT_NAMES.READY) {
      expect(events[0].data.mode).toBe('kafka');
      expect(events[0].data.lastEventId).toBe('15');
    }
    expect(events[1]).toEqual(catchupEvent);
    expect(finishCatchup).toHaveBeenCalledWith('15');
  });

  it('closes registration when catchup loading fails', async () => {
    const close = vi.fn();
    const registration: SseRegistration = {
      connectionId: 'conn-2',
      finishCatchup: vi.fn(),
      close,
    };
    const coordinator = new SseNotificationCoordinator(
      makePublisher({ registerBuffering: vi.fn(() => registration) }),
      makeCatchup({
        loadCatchup: vi.fn(async () => {
          throw new Error('pg timeout');
        }),
      }),
      { enabled: true, catchupLimit: 50 },
    );
    const { sink } = makeSink();

    await expect(coordinator.openStream(PAYER_A, null, sink)).rejects.toThrow('pg timeout');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('skips DB queries when committed domain event has no local subscribers', async () => {
    const loadAuthoritativeSnapshotForEvent = vi.fn(async () => []);
    const coordinator = new SseNotificationCoordinator(
      makePublisher({ hasSubscribers: vi.fn(() => false) }),
      makeCatchup({ loadAuthoritativeSnapshotForEvent }),
      { enabled: true, catchupLimit: 50 },
    );
    const domainEvent: BankingDomainEvent = {
      eventId: EVENT_1,
      schemaVersion: 1,
      occurredAtUs: '2026-01-01T00:00:00.000000Z',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_1,
      aggregateVersion: 1,
      payerId: PAYER_A,
      payerSeq: '19',
      eventType: 'banking.payment.hold-placed.v1',
      payload: {
        paymentId: PAYMENT_1,
        payerId: PAYER_A,
        obligationId: INVOICE_1,
        amountVnd: '500000',
        status: 'AWAITING_UNIVERSITY',
        acceptUntil: '2026-01-01T00:15:00.000000Z',
      },
    };

    await expect(coordinator.onCommittedDomainEvent(domainEvent)).resolves.toBe(0);
    expect(loadAuthoritativeSnapshotForEvent).not.toHaveBeenCalled();
  });

  it('publishes authoritative snapshots only for the committed payer', async () => {
    const snapshot: SseServerEvent = {
      id: '20',
      event: SSE_EVENT_NAMES.BALANCE_UPDATED,
      data: {
        postedBalanceVnd: '9000000',
        availableBalanceVnd: '8500000',
        payerSeq: '20',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const publishToPayer = vi.fn(() => 2);
    const coordinator = new SseNotificationCoordinator(
      makePublisher({ hasSubscribers: vi.fn(() => true), publishToPayer }),
      makeCatchup({ loadAuthoritativeSnapshotForEvent: vi.fn(async () => [snapshot]) }),
      { enabled: true, catchupLimit: 50 },
    );
    const domainEvent: BankingDomainEvent = {
      eventId: EVENT_1,
      schemaVersion: 1,
      occurredAtUs: '2026-01-01T00:00:00.000000Z',
      aggregateType: 'Payment',
      aggregateId: PAYMENT_1,
      aggregateVersion: 1,
      payerId: PAYER_A,
      payerSeq: '20',
      eventType: 'banking.payment.hold-placed.v1',
      payload: {
        paymentId: PAYMENT_1,
        payerId: PAYER_A,
        obligationId: INVOICE_1,
        amountVnd: '500000',
        status: 'AWAITING_UNIVERSITY',
        acceptUntil: '2026-01-01T00:15:00.000000Z',
      },
    };

    await expect(coordinator.onCommittedDomainEvent(domainEvent)).resolves.toBe(2);
    expect(publishToPayer).toHaveBeenCalledWith(PAYER_A, snapshot);
  });

  it('pushes fallback transition and catchup recovery mode switches to active payers', async () => {
    const published: Array<{ payerId: string; event: SseServerEvent }> = [];
    const coordinator = new SseNotificationCoordinator(
      makePublisher({
        activePayerIds: vi.fn(() => [PAYER_A]),
        minDeliveredSeqForPayer: vi.fn(() => '20'),
        publishToPayer: vi.fn((payerId, event) => {
          published.push({ payerId, event });
          return 1;
        }),
      }),
      makeCatchup({
        loadCatchup: vi.fn(async () => ({
          lastSeq: '22',
          events: [
            {
              id: '22',
              event: SSE_EVENT_NAMES.BALANCE_UPDATED,
              data: {
                postedBalanceVnd: '7000000',
                availableBalanceVnd: '7000000',
                payerSeq: '22',
                updatedAt: '2026-01-01T00:01:00.000Z',
              },
            },
          ],
        })),
      }),
      { enabled: true, catchupLimit: 50, initialKafkaReady: true },
    );

    await coordinator.onKafkaHealthChanged(false);
    expect(coordinator.isKafkaStreamReady()).toBe(false);
    expect(published[0]?.event.event).toBe(SSE_EVENT_NAMES.READY);
    if (published[0]?.event.event === SSE_EVENT_NAMES.READY) {
      expect(published[0].event.data.mode).toBe('fallback');
    }

    await coordinator.onKafkaHealthChanged(true);
    expect(coordinator.isKafkaStreamReady()).toBe(true);
    expect(published[1]?.event.event).toBe(SSE_EVENT_NAMES.BALANCE_UPDATED);
    expect(published[2]?.event.event).toBe(SSE_EVENT_NAMES.READY);
    if (published[2]?.event.event === SSE_EVENT_NAMES.READY) {
      expect(published[2].event.data.mode).toBe('kafka');
      expect(published[2].event.data.lastEventId).toBe('22');
    }
  });
});
