import { EventEmitter } from 'node:events';
import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES } from '@ibanking/contracts';
import { loadConfig } from '@ibanking/runtime/config';
import type { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';
import { formatSseFrame, parseAfterSeq, SseController } from './sse.controller';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';

function makeTestConfig() {
  return loadConfig('banking', {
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
    SSE_HEARTBEAT_MS: '5000',
  });
}

function makeFakeResponse() {
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  let flushed = false;
  return {
    headers,
    chunks,
    get flushed() {
      return flushed;
    },
    writableEnded: false,
    setHeader: vi.fn((name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
    }),
    status: vi.fn().mockReturnThis(),
    flushHeaders: vi.fn(() => {
      flushed = true;
    }),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: vi.fn(),
  };
}

describe('SseController', () => {
  it('validates Last-Event-ID and sinceSeq cursors cleanly', () => {
    expect(parseAfterSeq(undefined, undefined)).toBeNull();
    expect(parseAfterSeq('', '   ')).toBeNull();
    expect(parseAfterSeq('42', undefined)).toBe('42');
    expect(parseAfterSeq(undefined, '7')).toBe('7');
    expect(() => parseAfterSeq('not-a-number', undefined)).toThrow(HttpException);
  });

  it('formats standard SSE frames', () => {
    expect(
      formatSseFrame({
        id: '7',
        event: SSE_EVENT_NAMES.BALANCE_UPDATED,
        data: {
          postedBalanceVnd: '1000000',
          availableBalanceVnd: '900000',
          payerSeq: '7',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    ).toBe(
      'id: 7\nevent: balance.updated\ndata: {"postedBalanceVnd":"1000000","availableBalanceVnd":"900000","payerSeq":"7","updatedAt":"2026-01-01T00:00:00.000Z"}\n\n',
    );
  });

  it('throws 503 or 429 BEFORE flushing SSE headers when disabled or over connection limit', async () => {
    const disabledCoordinator = {
      openStream: vi.fn(async () => ({ ok: false as const, reason: 'disabled' as const })),
    } as unknown as SseNotificationCoordinator;
    const disabledController = new SseController(disabledCoordinator, makeTestConfig());
    const disabledRes = makeFakeResponse();

    await expect(
      disabledController.stream(PAYER_ID, undefined, undefined, new EventEmitter(), disabledRes),
    ).rejects.toThrow(HttpException);
    expect(disabledRes.flushed).toBe(false);

    const limitCoordinator = {
      openStream: vi.fn(async () => ({ ok: false as const, reason: 'connection_limit' as const })),
    } as unknown as SseNotificationCoordinator;
    const limitController = new SseController(limitCoordinator, makeTestConfig());
    const limitRes = makeFakeResponse();

    await expect(
      limitController.stream(PAYER_ID, undefined, undefined, new EventEmitter(), limitRes),
    ).rejects.toThrow(HttpException);
    expect(limitRes.flushed).toBe(false);
  });

  it('sets unbuffered SSE headers on first write, emits heartbeats, and closes registration on disconnect', async () => {
    vi.useFakeTimers();
    try {
      const regClose = vi.fn();
      const coordinator = {
        openStream: vi.fn(async (payerId, _afterSeq, sink) => {
          sink.writeEvent({
            id: '10',
            event: SSE_EVENT_NAMES.READY,
            data: {
              payerId,
              lastEventId: '10',
              mode: 'kafka',
              connectedAt: '2026-01-01T00:00:00.000Z',
            },
          });
          return {
            ok: true as const,
            registration: {
              connectionId: 'c1',
              finishCatchup: vi.fn(),
              close: regClose,
            },
          };
        }),
      } as unknown as SseNotificationCoordinator;

      const controller = new SseController(coordinator, makeTestConfig());
      const req = new EventEmitter();
      const res = makeFakeResponse();

      await controller.stream(PAYER_ID, '5', undefined, req, res);

      expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      expect(res.headers.get('x-accel-buffering')).toBe('no');
      expect(res.flushed).toBe(true);
      expect(res.chunks[0]).toContain('event: stream.ready');

      await vi.advanceTimersByTimeAsync(5_100);
      expect(res.chunks.some((c) => c.startsWith(': heartbeat '))).toBe(true);

      req.emit('close');
      expect(regClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
