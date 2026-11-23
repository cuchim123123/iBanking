import { z } from 'zod';
import type { SseServerEvent } from '@ibanking/contracts';
import { apiError } from '@ibanking/runtime/http-errors';
import type { SseEventSink, SseRegistration } from '../../application/ports/sse-stream.port';

export interface SseHttpRequestLike {
  once(event: 'close' | 'aborted', listener: () => void): unknown;
}

export interface SseHttpResponseLike {
  readonly writableEnded: boolean;
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  flushHeaders?: () => void;
  write(chunk: string): boolean;
  end(): unknown;
}

const seqSchema = z
  .string()
  .trim()
  .regex(/^(0|[1-9][0-9]*)$/, 'Invalid event sequence cursor');

export function formatSseFrame(event: SseServerEvent): string {
  return `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export function parseAfterSeq(
  lastEventId: string | undefined,
  sinceSeq: string | undefined,
): string | null {
  const candidate = lastEventId?.trim() || sinceSeq?.trim() || '';
  if (!candidate) {
    return null;
  }
  const parsed = seqSchema.safeParse(candidate);
  if (!parsed.success) {
    throw apiError(400, 'VALIDATION_ERROR', 'Invalid SSE event sequence cursor');
  }
  return parsed.data;
}

/**
 * Adapter translating Node/Express HTTP chunked responses and heartbeat timers
 * into an SseEventSink session without polluting SseController.
 */
export class SseHttpStreamSession implements SseEventSink {
  private closed = false;
  private flushed = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private registration: SseRegistration | null = null;

  constructor(
    private readonly request: SseHttpRequestLike,
    private readonly response: SseHttpResponseLike,
    private readonly heartbeatMs: number,
  ) {
    this.request.once('close', () => this.dispose());
    this.request.once('aborted', () => this.dispose());
  }

  get isClosed(): boolean {
    return this.closed || this.response.writableEnded;
  }

  writeEvent(event: SseServerEvent): void {
    if (this.isClosed) {
      this.dispose();
      return;
    }
    this.ensureHeadersFlushed();
    try {
      this.response.write(formatSseFrame(event));
    } catch {
      this.dispose();
    }
  }

  close(): void {
    const wasFlushed = this.flushed;
    this.dispose();
    if (wasFlushed && !this.response.writableEnded) {
      try {
        this.response.end();
      } catch {
        // ignore closed socket on shutdown
      }
    }
  }

  attach(registration: SseRegistration): void {
    if (this.isClosed) {
      registration.close();
      return;
    }
    this.registration = registration;
    this.ensureHeadersFlushed();

    this.heartbeatTimer = setInterval(() => {
      if (this.isClosed) {
        this.dispose();
        return;
      }
      try {
        this.response.write(': keepalive\n\n');
      } catch {
        this.dispose();
      }
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  dispose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.registration) {
      const reg = this.registration;
      this.registration = null;
      reg.close();
    }
  }

  private ensureHeadersFlushed(): void {
    if (this.flushed) {
      return;
    }
    this.flushed = true;
    this.response.status(200);
    this.response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    this.response.setHeader('Cache-Control', 'no-cache, no-transform');
    this.response.setHeader('Connection', 'keep-alive');
    this.response.setHeader('X-Accel-Buffering', 'no');
    this.response.flushHeaders?.();
  }
}
