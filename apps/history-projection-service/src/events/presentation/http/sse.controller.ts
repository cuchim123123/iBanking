import { Controller, Get, Headers, Inject, Query, Req, Res, UseGuards } from '@nestjs/common';
import { SERVICE_CONFIG, type HistoryProjectionConfig } from '@ibanking/runtime/config';
import { apiError } from '@ibanking/runtime/http-errors';
import { CurrentUser } from '../../../presentation/http/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../../presentation/http/guards/jwt-auth.guard';
import { SseNotificationCoordinator } from '../../application/services/sse-notification.coordinator';
import {
  formatSseFrame,
  parseAfterSeq,
  type SseHttpRequestLike,
  type SseHttpResponseLike,
  SseHttpStreamSession,
} from './sse-stream.writer';

export { formatSseFrame, parseAfterSeq };

@Controller('api/v1/events')
@UseGuards(JwtAuthGuard)
export class SseController {
  constructor(
    @Inject(SseNotificationCoordinator)
    private readonly coordinator: SseNotificationCoordinator,
    @Inject(SERVICE_CONFIG)
    private readonly config: HistoryProjectionConfig,
  ) {}

  @Get('stream')
  async stream(
    @CurrentUser() payerId: string,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Query('sinceSeq') sinceSeq: string | undefined,
    @Req() request: SseHttpRequestLike,
    @Res() response: SseHttpResponseLike,
  ): Promise<void> {
    const afterSeq = parseAfterSeq(lastEventId, sinceSeq);
    const session = new SseHttpStreamSession(request, response, this.config.SSE_HEARTBEAT_MS);

    let result;
    try {
      result = await this.coordinator.openStream(payerId, afterSeq, session);
    } catch (error) {
      session.dispose();
      throw error;
    }

    if (!result.ok) {
      session.dispose();
      if (result.reason === 'disabled') {
        throw apiError(503, 'SSE_DISABLED', 'Realtime notifications are currently disabled');
      }
      throw apiError(429, 'SSE_CONNECTION_LIMIT', 'Too many open realtime streams');
    }

    session.attach(result.registration);
  }
}
