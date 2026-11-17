import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES, type SseServerEvent } from '@ibanking/contracts';
import { loadConfig } from '@ibanking/runtime/config';
import { SseBrokerService } from './sse-broker.service';

const PAYER_A = '11111111-1111-4111-8111-111111111111';
const PAYER_B = '99999999-9999-4999-8999-999999999999';
const PAYMENT_1 = '22222222-2222-4222-8222-222222222222';
const INVOICE_1 = '33333333-3333-4333-8333-333333333333';

function makeTestConfig(overrides: Record<string, string> = {}) {
  const cfg = loadConfig('banking', {
    PORT: '3101',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/banking',
    DATABASE_TIMEOUT_MS: '5000',
    PARTNER_BANK_ID: 'ibanking',
    TUITION_CALLBACK_TOKEN: 'dev_callback_token_32_characters_',
    BANK_PARTNER_TOKEN: 'dev_partner_token_32_characters__',
    TUITION_WINDOW_SECONDS: '900',
    OTP_HMAC_KEY: 'dev_otp_hmac_key_32_chars_minimum',
    OTP_TTL_SECONDS: '300',
    OTP_ATTEMPT_LIMIT: '5',
    OTP_ISSUANCE_LIMIT: '12',
    OTP_ISSUANCE_WINDOW_SECONDS: '300',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SMTP_TIMEOUT_MS: '3000',
    SMTP_FROM: 'noreply@example.test',
    JWT_SECRET: 'dev_jwt_secret_at_least_32_characters',
    ACCESS_TOKEN_TTL_SECONDS: '900',
    TUITION_BASE_URL: 'http://localhost:3102',
    TUITION_TIMEOUT_MS: '2000',
    WORK_POLL_MS: '200',
    WORK_LEASE_MS: '30000',
    WORK_ATTEMPT_LIMIT: '20',
    WORK_INQUIRY_MS: '500',
    SSE_MAX_CONNECTIONS_PER_PAYER: '2',
    SSE_MAX_TOTAL_CONNECTIONS: '10',
    ...overrides,
  });
  return { ...cfg, SSE_MAX_TOTAL_CONNECTIONS: 3 };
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
    expect(reg).not.toBeNull();

    // Events arriving while catchup query is in flight stay buffered.
    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('9', 'PENDING_OTP'))).toBe(0);
    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('10', 'PROCESSING'))).toBe(0);
    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('11', 'SUCCEEDED'))).toBe(0);
    expect(delivered).toHaveLength(0);

    reg?.finishCatchup('10');

    expect(delivered.map((e) => e.id)).toEqual(['11']);
  });

  it('drops duplicate or out-of-order payment and balance updates per sequence watermark', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const delivered: SseServerEvent[] = [];

    const reg = broker.registerBuffering(PAYER_A, {
      writeEvent: (e) => delivered.push(e),
      close: vi.fn(),
    });
    reg?.finishCatchup('10');

    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('12', 'SUCCEEDED'))).toBe(1);
    // Out-of-order / duplicate older sequence should be ignored.
    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('11', 'PROCESSING'))).toBe(0);
    expect(broker.publishToPayer(PAYER_A, makePaymentEvent('12', 'SUCCEEDED'))).toBe(0);

    // Pre-catchup sequence arriving late from Kafka for a payment not yet seen post-catchup must also be dropped.
    const latePreCatchupOtherPayment: SseServerEvent = {
      id: '9',
      event: SSE_EVENT_NAMES.PAYMENT_UPDATED,
      data: {
        paymentId: '77777777-7777-4777-8777-777777777777',
        invoiceId: INVOICE_1,
        status: 'PROCESSING',
        deliveryStatus: 'ACCEPTED_BY_SMTP',
        amountVnd: '500000',
        payerSeq: '9',
      },
    };
    expect(broker.publishToPayer(PAYER_A, latePreCatchupOtherPayment)).toBe(0);

    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('15', '8000000'))).toBe(1);
    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('14', '9000000'))).toBe(0);

    expect(delivered.map((e) => `${e.event}:${e.id}`)).toEqual([
      'payment.updated:12',
      'balance.updated:15',
    ]);
    expect(broker.minDeliveredSeqForPayer(PAYER_A)).toBe('15');
  });

  it('enforces per-payer and global connection limits and reclaims closed slots', () => {
    const broker = new SseBrokerService(makeTestConfig());

    const r1 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    const r2 = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    const r3Denied = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });

    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r3Denied).toBeNull();

    const r3PayerB = broker.registerBuffering(PAYER_B, { writeEvent: vi.fn(), close: vi.fn() });
    const r4GlobalLimit = broker.registerBuffering(PAYER_B, {
      writeEvent: vi.fn(),
      close: vi.fn(),
    });
    expect(r3PayerB).not.toBeNull();
    expect(r4GlobalLimit).toBeNull();

    r1?.close();
    const r5AfterClose = broker.registerBuffering(PAYER_A, { writeEvent: vi.fn(), close: vi.fn() });
    expect(r5AfterClose).not.toBeNull();
    expect(broker.getConnectionCounts()).toEqual({ total: 3, payers: 2 });

    broker.onApplicationShutdown();
    expect(broker.getConnectionCounts()).toEqual({ total: 0, payers: 0 });
  });

  it('removes subscriber immediately if sink throws on write', () => {
    const broker = new SseBrokerService(makeTestConfig());
    const closeSpy = vi.fn();
    const reg = broker.registerBuffering(PAYER_A, {
      writeEvent: () => {
        throw new Error('broken pipe');
      },
      close: closeSpy,
    });
    reg?.finishCatchup('1');

    expect(broker.publishToPayer(PAYER_A, makeBalanceEvent('2', '5000000'))).toBe(0);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(broker.hasSubscribers(PAYER_A)).toBe(false);
  });
});
