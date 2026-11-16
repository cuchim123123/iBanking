import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts/sse';
import { createSseStreamParser, SseHttpError, streamBankingEvents } from './banking-events';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_ID = '33333333-3333-4333-8333-333333333333';

describe('banking-events SSE client', () => {
  it('parses chunked SSE frames, ignores heartbeats, and validates typed contracts', () => {
    const events: SseServerEvent[] = [];
    const parser = createSseStreamParser((e) => events.push(e));

    const chunk1 = [
      ': heartbeat 2026-01-01T00:00:00Z\n\n',
      'id: 5\n',
      'event: stream.ready\n',
      `data: {"payerId":"${PAYER_ID}","lastEventId":"5","mode":"kafka",`,
    ].join('');
    const chunk2 = [
      '"connectedAt":"2026-01-01T00:00:00.000Z"}\n\n',
      'id: 6\n',
      'event: payment.updated\n',
      `data: {"paymentId":"${PAYMENT_ID}","invoiceId":"${INVOICE_ID}","status":"SUCCEEDED","deliveryStatus":"ACCEPTED_BY_SMTP","amountVnd":"1000000","payerSeq":"6"}\n\n`,
    ].join('');

    parser.push(chunk1);
    expect(events).toHaveLength(0);

    parser.push(chunk2);
    expect(events).toHaveLength(2);
    expect(events[0]?.event).toBe(SSE_EVENT_NAMES.READY);
    expect(events[1]?.event).toBe(SSE_EVENT_NAMES.PAYMENT_UPDATED);

    // Invalid payloads are safely ignored.
    parser.push('id: 7\nevent: balance.updated\ndata: {"postedBalanceVnd":-1}\n\n');
    expect(events).toHaveLength(2);
  });

  it('sends Authorization Bearer and Last-Event-ID headers and raises SseHttpError on 401', async () => {
    const capturedHeaders: Record<string, string>[] = [];
    const encoder = new TextEncoder();

    const okFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `id: 8\nevent: balance.updated\ndata: {"postedBalanceVnd":"5000000","availableBalanceVnd":"4000000","payerSeq":"8","updatedAt":"2026-01-01T00:00:00Z"}\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });

    const received: SseServerEvent[] = [];
    const ac = new AbortController();
    await streamBankingEvents({
      token: 'jwt-token',
      lastEventId: '7',
      signal: ac.signal,
      onEvent: (e) => received.push(e),
      fetchImpl: okFetch as unknown as typeof fetch,
    });

    expect(capturedHeaders[0]?.Authorization).toBe('Bearer jwt-token');
    expect(capturedHeaders[0]?.['Last-Event-ID']).toBe('7');
    expect(received).toHaveLength(1);
    expect(received[0]?.id).toBe('8');

    const errFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Expired token' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    });

    await expect(
      streamBankingEvents({
        token: 'bad',
        signal: ac.signal,
        onEvent: vi.fn(),
        fetchImpl: errFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrowError(SseHttpError);
  });
});
