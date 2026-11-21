import { Logger } from '@nestjs/common';
import type { PaymentTimelineResponse } from '@ibanking/contracts';
import type {
  HistoryCursor,
  HistoryEntry,
  HistoryFilters,
  PaymentHistoryReadPort,
} from '../ports/payment-history.dao.port';
import type { PaymentStatusReadPort, PaymentStatusView } from '../ports/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../ports/payment-timeline.dao.port';
import type {
  ReadModelObservabilityPort,
  ReadModelQueryKind,
  ReadModelSource,
  ReadProjectionWatermarkPort,
} from '../ports/read-model-watermark.port';

export type ReadModelMode = 'read_with_watermark_fallback' | 'authoritative_fallback_only';

export interface CqrsRouteConfig {
  readonly mode: ReadModelMode;
  readonly readWatermarks: ReadProjectionWatermarkPort;
  readonly observability?: ReadModelObservabilityPort;
}

export class DefaultReadModelObservability implements ReadModelObservabilityPort {
  private readonly logger = new Logger(DefaultReadModelObservability.name);

  recordReadRoute(query: ReadModelQueryKind, source: ReadModelSource, reason?: string): void {
    if (source === 'authoritative-grpc-fallback') {
      this.logger.debug(`Routed ${query} to ${source}${reason ? `: ${reason}` : ''}`);
    }
  }

  recordShadowDrift(query: ReadModelQueryKind, payerId: string, detail: string): void {
    this.logger.warn(`Shadow drift on ${query} for payer ${payerId}: ${detail}`);
  }
}

export class CqrsPaymentStatusRouter implements PaymentStatusReadPort {
  constructor(
    private readonly readDao: PaymentStatusReadPort,
    private readonly fallbackDao: PaymentStatusReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  async find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    if (!this.routeConfig.readWatermarks.isAvailable()) {
      this.routeConfig.observability?.recordReadRoute(
        'status',
        'authoritative-grpc-fallback',
        'read_db_unconfigured',
      );
      return this.fallbackDao.find(payerId, paymentId);
    }

    try {
      const readResult = await this.readDao.find(payerId, paymentId);
      if (readResult) {
        this.routeConfig.observability?.recordReadRoute('status', 'read-db');
        return readResult;
      }
      // If not yet materialized in read model, fall back to authoritative gRPC
      this.routeConfig.observability?.recordReadRoute(
        'status',
        'authoritative-grpc-fallback',
        'not_found_in_mongo',
      );
      return this.fallbackDao.find(payerId, paymentId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'read_db_error';
      this.routeConfig.observability?.recordReadRoute(
        'status',
        'authoritative-grpc-fallback',
        `error:${reason}`,
      );
      return this.fallbackDao.find(payerId, paymentId);
    }
  }
}

export class CqrsPaymentTimelineRouter implements PaymentTimelineReadPort {
  constructor(
    private readonly readDao: PaymentTimelineReadPort,
    private readonly fallbackDao: PaymentTimelineReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  async findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    if (!this.routeConfig.readWatermarks.isAvailable()) {
      this.routeConfig.observability?.recordReadRoute(
        'timeline',
        'authoritative-grpc-fallback',
        'read_db_unconfigured',
      );
      return this.fallbackDao.findTimeline(payerId, paymentId);
    }

    try {
      const readResult = await this.readDao.findTimeline(payerId, paymentId);
      if (readResult) {
        this.routeConfig.observability?.recordReadRoute('timeline', 'read-db');
        return readResult;
      }
      this.routeConfig.observability?.recordReadRoute(
        'timeline',
        'authoritative-grpc-fallback',
        'not_found_in_mongo',
      );
      return this.fallbackDao.findTimeline(payerId, paymentId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'read_db_error';
      this.routeConfig.observability?.recordReadRoute(
        'timeline',
        'authoritative-grpc-fallback',
        `error:${reason}`,
      );
      return this.fallbackDao.findTimeline(payerId, paymentId);
    }
  }
}

export class CqrsPaymentHistoryRouter implements PaymentHistoryReadPort {
  constructor(
    private readonly readDao: PaymentHistoryReadPort,
    private readonly routeConfig: CqrsRouteConfig,
    private readonly fallbackDao?: PaymentHistoryReadPort,
  ) {}

  async list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]> {
    if (!this.routeConfig.readWatermarks.isAvailable()) {
      if (this.fallbackDao) {
        this.routeConfig.observability?.recordReadRoute(
          'history',
          'authoritative-grpc-fallback',
          'read_db_unconfigured',
        );
        return this.fallbackDao.list(payerId, cursor, limit, filters);
      }
      throw new Error('History read store is unconfigured');
    }
    try {
      const result = await this.readDao.list(payerId, cursor, limit, filters);
      this.routeConfig.observability?.recordReadRoute('history', 'read-db');
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'read_db_error';
      if (this.fallbackDao) {
        this.routeConfig.observability?.recordReadRoute(
          'history',
          'authoritative-grpc-fallback',
          `error:${reason}`,
        );
        return this.fallbackDao.list(payerId, cursor, limit, filters);
      }
      this.routeConfig.observability?.recordReadRoute('history', 'read-db', `error:${reason}`);
      throw error;
    }
  }
}
