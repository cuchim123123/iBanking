import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts/sse';
import { SseHttpError, type StreamBankingEventsOptions } from '../api/banking-events';
import { useBankingEvents } from './use-banking-events';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';

describe('useBankingEvents', () => {
  it('connects to SSE, applies monotonic balance/payment updates, and deduplicates out-of-order sequences', async () => {
    let emitEvent: ((event: SseServerEvent) => void) | undefined;
    const streamImpl = vi.fn(async ({ signal, onEvent }: StreamBankingEventsOptions) => {
      emitEvent = onEvent;
      onEvent({
        id: '10',
        event: SSE_EVENT_NAMES.READY,
        data: {
          payerId: PAYER_ID,
          lastEventId: '10',
          mode: 'kafka',
          connectedAt: '2026-01-01T00:00:00.000Z',
        },
      });
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    const { result, unmount } = renderHook(() =>
      useBankingEvents({
        token: 'jwt-1',
        onSessionExpired: vi.fn(),
        streamImpl,
      }),
    );

    await waitFor(() => expect(result.current.streamMode).toBe('live'));
    expect(result.current.lastEventId).toBe('10');

    act(() => {
      emitEvent?.({
        id: '12',
        event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
        data: {
          paymentId: PAYMENT_ID,
          invoiceId: INVOICE_ID,
          status: 'SUCCEEDED',
          deliveryStatus: 'ACCEPTED_BY_SMTP',
          amountVnd: '1000000',
          payerSeq: '12',
        },
      });
      // Stale older event for same payment should be ignored.
      emitEvent?.({
        id: '11',
        event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
        data: {
          paymentId: PAYMENT_ID,
          invoiceId: INVOICE_ID,
          status: 'PROCESSING',
          deliveryStatus: 'ACCEPTED_BY_SMTP',
          amountVnd: '1000000',
          payerSeq: '11',
        },
      });
      emitEvent?.({
        id: '12',
        event: SSE_EVENT_NAMES.BALANCE_UPDATED,
        data: {
          postedBalanceVnd: '9000000',
          availableBalanceVnd: '9000000',
          payerSeq: '12',
          updatedAt: '2026-01-01T00:00:01.000Z',
        },
      });
    });

    expect(result.current.paymentUpdatesById[PAYMENT_ID]?.status).toBe('SUCCEEDED');
    expect(result.current.balanceUpdate?.postedBalanceVnd).toBe('9000000');

    unmount();
  });

  it('switches to fallback mode on disconnect and reconnects with Last-Event-ID until recovery', async () => {
    const seenLastIds: Array<string | null | undefined> = [];
    let attempt = 0;

    const streamImpl = vi.fn(
      async ({ lastEventId, signal, onEvent }: StreamBankingEventsOptions) => {
        seenLastIds.push(lastEventId);
        attempt += 1;
        if (attempt === 1) {
          onEvent({
            id: '10',
            event: SSE_EVENT_NAMES.READY,
            data: {
              payerId: PAYER_ID,
              lastEventId: '10',
              mode: 'fallback',
              connectedAt: '2026-01-01T00:00:00.000Z',
            },
          });
          throw new Error('temporary disconnect');
        }
        onEvent({
          id: '14',
          event: SSE_EVENT_NAMES.READY,
          data: {
            payerId: PAYER_ID,
            lastEventId: '14',
            mode: 'kafka',
            connectedAt: '2026-01-01T00:00:05.000Z',
          },
        });
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    );

    const { result, unmount } = renderHook(() =>
      useBankingEvents({
        token: 'jwt-2',
        onSessionExpired: vi.fn(),
        reconnectBaseDelayMs: 0,
        reconnectMaxDelayMs: 0,
        connectGraceMs: 0,
        streamImpl,
      }),
    );

    await waitFor(() => expect(result.current.streamMode).toBe('live'));
    expect(seenLastIds).toEqual([null, '10']);
    expect(result.current.lastEventId).toBe('14');

    unmount();
  });

  it('calls onSessionExpired and stops reconnecting on 401 Unauthorized', async () => {
    const onSessionExpired = vi.fn();
    const streamImpl = vi.fn(async () => {
      throw new SseHttpError(401, 'UNAUTHORIZED', 'Expired token');
    });

    const { unmount } = renderHook(() =>
      useBankingEvents({
        token: 'expired-jwt',
        onSessionExpired,
        reconnectBaseDelayMs: 10,
        reconnectMaxDelayMs: 10,
        connectGraceMs: 0,
        streamImpl,
      }),
    );

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1));
    expect(streamImpl).toHaveBeenCalledTimes(1);

    unmount();
  });
});
