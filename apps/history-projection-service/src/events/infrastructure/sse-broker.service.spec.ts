import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts';
import { loadConfig } from '@ibanking/runtime/config';
import { SseBrokerService } from './sse-broker.service';

const PAYER_A = '11111111-1111-4111-8111-111111111111';
const PAYER_B = '99999999-9999-4999-8999-999999999999';
const PAYMENT_1 = '22222222-2222-4222-8222-222222222222';
const INVOICE_1 = '33333333-3333-4333-8333-333333333333';

function makeTestConfig(overrides: Record<string, string> = {}) {
  const cfg = loadConfig('history-projection', {
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
    SSE_MAX_CONNECTIONS_PER_PAYER: '2',
    SSE_MAX_TOTAL_CONNECTIONS: '3',
    ...overrides,
  });
  return cfg;
}

function makePaymentEvent(
  seq: string,
  status: 'PENDING_OTP' | 'PROCESSING' | 'SUCCEEDED',
): SseServerEvent {
  return {
    id: seq,
    event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
    data: {
      paymentId: PAYMENT_1,
      invoiceId: INVOICE_1,
      status,
      deliveryStatus: 'ACCEPTED_BY_SMTP',
      amountVnd: '1000000',
      payerSeq: seq,
    },
  };
}

function makeBalanceEvent(seq: string, availableBalanceVnd: string): SseServerEvent {
  return {
    id: seq,
    event: SSE_EVENT_NAMES.BALANCE_UPDATED,
    data: {
      postedBalanceVnd: '10000000',
      availableBalanceVnd,
      payerSeq: seq,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  };
}

describe('SseBrokerService', () => {
  it('isolates subscribers by payerId and prevents cross-account event leakage', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const eventsA: SseServerEvent[] = [];
    const eventsB: SseServerEvent[] = [];

    const regA = broker.registerBuffering(PAYER_A, {
      writeEvent: (e) => eventsA.push(e),
      close: vi.fn(),
    });
    const regB = broker.registerBuffering(PAYER_B, {
      writeEvent: (e) => eventsB.push(e),
      close: vi.fn(),
    });
    regA?.finishCatchup('10');
    regB?.finishCatchup('10');

    const delivered = broker.publishToPayer(PAYER_A, makeBalanceEvent('11', '9000000'));
    expect(delivered).toBe(1);
    expect(eventsA).toHaveLength(1);
    expect(eventsB).toHaveLength(0);
  });

  it('buffers during catchup, drops stale <= watermark events, and flushes strictly newer events', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const delivered: SseServerEvent[] = [];

    const reg = broker.registerBuffering(PAYER_A, {
      writeEvent: (e) => delivered.push(e),
      close: vi.fn(),
    });

    // While buffering
    broker.publishToPayer(PAYER_A, makePaymentEvent('5', 'PROCESSING'));
    broker.publishToPayer(PAYER_A, makePaymentEvent('12', 'SUCCEEDED'));
    expect(delivered).toHaveLength(0);

    // Finish catchup at watermark 10: event 5 dropped, event 12 flushed
    reg?.finishCatchup('10');
    expect(delivered).toHaveLength(1);
    expect(delivered[0].id).toBe('12');
  });

  it('enforces per-payer connection limits', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const reg1 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    const reg2 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    const reg3 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });

    expect(reg1).not.toBeNull();
    expect(reg2).not.toBeNull();
    expect(reg3).toBeNull(); // Max per payer is 2
  });

  it('enforces total global connection limits', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const reg1 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    const reg2 = broker.registerBuffering(PAYER_B, { writeEvent: vi.fn(), close: vi.fn() });
    const reg3 = broker.registerBuffering('88888888-8888-4888-8888-888888888888', {
      writeEvent: vi.fn(),
      close: vi.fn(),
    });
    const reg4 = broker.registerBuffering('77777777-7777-4777-8777-777777777777', {
      writeEvent: vi.fn(),
      close: vi.fn(),
    });

    expect(reg1).not.toBeNull();
    expect(reg2).not.toBeNull();
    expect(reg3).not.toBeNull();
    expect(reg4).toBeNull(); // Max total is 3
  });

  it('tracks independent payment and balance watermarks and delivers reserve/capture/release sequence updates', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const delivered: SseServerEvent[] = [];

    const reg = broker.registerBuffering(PAYER_A, {
      writeEvent: (e) => delivered.push(e),
      close: vi.fn(),
    });
    // Catchup completed at higher payment seq (10) than account seq (1)
    reg?.finishCatchup('10:1');

    // Reserve event with balance seq 2 (< payment seq 10!) must deliver and advance min cursor
    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('2', '8000000'))).toBe(1);
    // Duplicate / stale balance seq 2 or 1 must be ignored
    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('2', '8000000'))).toBe(0);
    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('1', '10000000'))).toBe(0);
    // Release or capture event with balance seq 3 must deliver
    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('3', '10000000'))).toBe(1);

    expect(delivered).toHaveLength(2);
    expect(broker.minDeliveredSeqForPayer(PAYER_A)).toBe('10:3');
  });
});
