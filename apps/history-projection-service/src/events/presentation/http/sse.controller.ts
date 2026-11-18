import { Controller, Get, Headers, Inject, Query, Req, Res, UseGuards } from '@nestjs/common';
import { payerSeqSchema, type SseServerEvent } from '@ibanking/contracts';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { CurrentUser } from '../../../presentation/http/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../../presentation/http/guards/jwt-auth.guard';
import { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';

interface SseHttpRequest {
  on(event: 'close', listener: () => void): void;
}

interface SseHttpResponse {
  writableEnded?: boolean;
  setHeader(name: string, value: string): void;
  status(code: number): SseHttpResponse;
  flushHeaders?(): void;
  write(chunk: string): boolean;
  end(): void;
}

export function formatSseFrame(event: SseServerEvent): string {
  return `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export function parseAfterSeq(
  lastEventIdHeader: string | undefined,
  sinceSeqQuery: string | undefined,
): string | null {
  const candidate = lastEventIdHeader ?? sinceSeqQuery;
  if (candidate === undefined || candidate.trim() === '') {
    return null;
  }
  const parsed = payerSeqSchema.safeParse(candidate.trim());
  if (!parsed.success) {
    throw apiError(400, 'INVALID_SSE_CURSOR', 'Invalid Last-Event-ID / sinceSeq cursor');
  }
  return parsed.data;
}

@Controller('api/v1/events')
@UseGuards(JwtAuthGuard)
export class SseController {
  constructor(
    private readonly coordinator: SseNotificationCoordinator,
    @Inject(SERVICE_CONFIG) private readonly config: HistoryProjectionConfig,
  ) {}

  @Get('stream')
  async stream(
    @CurrentUser() payerId: string,
    @Headers('last-event-id') lastEventIdHeader: string | undefined,
    @Query('sinceSeq') sinceSeqQuery: string | undefined,
    @Req() request: SseHttpRequest,
    @Res() response: SseHttpResponse,
  ): Promise<void> {
    const afterSeq = parseAfterSeq(lastEventIdHeader, sinceSeqQuery);

    const state: {
      headersSent: boolean;
      closed: boolean;
      registrationClose?: () => void;
      heartbeatTimer?: NodeJS.Timeout;
    } = {
      headersSent: false,
      closed: false,
    };

    const cleanup = () => {
      if (state.closed) return;
      state.closed = true;
      if (state.heartbeatTimer !== undefined) {
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = undefined;
      }
    };

    const ensureHeaders = () => {
      if (state.headersSent) return;
      state.headersSent = true;
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      response.setHeader('Cache-Control', 'no-cache, no-transform');
      response.setHeader('Connection', 'keep-alive');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders?.();
    };

    request.on('close', () => {
      cleanup();
      state.registrationClose?.();
    });

    const sink = {
      writeEvent: (event: SseServerEvent) => {
        if (state.closed || response.writableEnded) {
          throw new Error('SSE stream closed');
        }
        ensureHeaders();
        response.write(formatSseFrame(event));
      },
      close: () => {
        cleanup();
        if (state.headersSent && !response.writableEnded) {
          response.end();
        }
      },
    };

    const result = await this.coordinator.openStream(payerId, afterSeq, sink);
    if (!result.ok) {
      cleanup();
      if (result.reason === 'disabled') {
        throw apiError(503, 'SSE_DISABLED', 'Realtime notifications are currently disabled');
      }
      throw apiError(429, 'SSE_CONNECTION_LIMIT', 'Too many open realtime streams');
    }
    if (state.closed || response.writableEnded) {
      result.registration.close();
      return;
    }

    state.registrationClose = () => result.registration.close();

    state.heartbeatTimer = setInterval(() => {
      if (state.closed || response.writableEnded) {
        cleanup();
        result.registration.close();
        return;
      }
      try {
        ensureHeaders();
        response.write(`: heartbeat ${new Date().toISOString()}\n\n`);
      } catch {
        cleanup();
        result.registration.close();
      }
    }, this.config.SSE_HEARTBEAT_MS);
    state.heartbeatTimer.unref();
  }
}
