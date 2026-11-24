import { EventEmitter } from 'node:events';
import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SSE_EVENT_NAMES } from '@ibanking/contracts';
import { loadConfig } from '@ibanking/runtime/config';
import type { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';
import { formatSseFrame, parseAfterSeq, SseController } from './sse.controller';

const PAYER_ID = '11111111-1111-4111-8111-111111111111';

function makeTestConfig() {
  return loadConfig('history-projection', {
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long',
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
    expect(parseAfterSeq('42:7', undefined)).toBe('42:7');
    expect(parseAfterSeq(undefined, '7')).toBe('7');
    expect(() => parseAfterSeq('not-a-number', undefined)).toThrow(HttpException);
    expect(() => parseAfterSeq('42:bad', undefined)).toThrow(HttpException);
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
      disabledController.stream(
        PAYER_ID,
        undefined,
        undefined,
        new EventEmitter() as unknown as never,
        disabledRes as unknown as never,
      ),
    ).rejects.toThrow(HttpException);
    expect(disabledRes.flushed).toBe(false);

    const limitCoordinator = {
      openStream: vi.fn(async () => ({ ok: false as const, reason: 'connection_limit' as const })),
    } as unknown as SseNotificationCoordinator;
    const limitController = new SseController(limitCoordinator, makeTestConfig());
    const limitRes = makeFakeResponse();

    await expect(
      limitController.stream(
        PAYER_ID,
        undefined,
        undefined,
        new EventEmitter() as unknown as never,
        limitRes as unknown as never,
      ),
    ).rejects.toThrow(HttpException);
    expect(limitRes.flushed).toBe(false);
  });
});
