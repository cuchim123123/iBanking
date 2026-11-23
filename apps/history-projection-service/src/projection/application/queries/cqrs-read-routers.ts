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
  ReadProjectionWatermarkPort,
} from '../ports/read-model-watermark.port';

export type ReadModelMode = 'read_with_watermark_fallback' | 'authoritative_fallback_only';

export interface CqrsRouteConfig {
  readonly mode: ReadModelMode;
  readonly readWatermarks: ReadProjectionWatermarkPort;
  readonly observability?: ReadModelObservabilityPort;
}

export class DefaultReadModelObservability implements ReadModelObservabilityPort {
  recordReadRoute(
    query: ReadModelQueryKind,
    source: 'read-db' | 'authoritative-grpc-fallback',
    reason?: string,
  ): void {
    if (source === 'authoritative-grpc-fallback') {
      console.warn(
        `[DefaultReadModelObservability] Routed ${query} to ${source}${reason ? `: ${reason}` : ''}`,
      );
    }
  }

  recordShadowDrift(query: ReadModelQueryKind, payerId: string, detail: string): void {
    console.warn(
      `[DefaultReadModelObservability] Shadow drift on ${query} for payer ${payerId}: ${detail}`,
    );
  }
}

interface CqrsReadExecution<T> {
  readonly queryKind: ReadModelQueryKind;
  readonly payerId: string;
  readonly read: () => Promise<T>;
  readonly fallback?: () => Promise<T>;
  readonly isMissing: (result: T) => boolean;
}

type ReadRoutingStrategy = <T>(config: CqrsRouteConfig, exec: CqrsReadExecution<T>) => Promise<T>;

const READ_ROUTING_STRATEGIES: Record<ReadModelMode, ReadRoutingStrategy> = {
  authoritative_fallback_only: async <T>(
    config: CqrsRouteConfig,
    exec: CqrsReadExecution<T>,
  ): Promise<T> => {
    if (exec.fallback) {
      config.observability?.recordReadRoute(
        exec.queryKind,
        'authoritative-grpc-fallback',
        'authoritative_fallback_only',
      );
      return exec.fallback();
    }
    config.observability?.recordReadRoute(exec.queryKind, 'read-db', 'no_fallback_configured');
    return exec.read();
  },

  read_with_watermark_fallback: async <T>(
    config: CqrsRouteConfig,
    exec: CqrsReadExecution<T>,
  ): Promise<T> => {
    if (!config.readWatermarks.isAvailable()) {
      if (exec.fallback) {
        config.observability?.recordReadRoute(
          exec.queryKind,
          'authoritative-grpc-fallback',
          'read_db_unavailable',
        );
        return exec.fallback();
      }
      return exec.read();
    }

    try {
      const readResult = await exec.read();
      if (!exec.isMissing(readResult) || !exec.fallback) {
        config.observability?.recordReadRoute(exec.queryKind, 'read-db');
        return readResult;
      }

      const watermark = await config.readWatermarks.findWatermark(exec.payerId).catch(() => null);
      const reason = watermark === null ? 'watermark_missing' : 'projection_lag';
      config.observability?.recordReadRoute(exec.queryKind, 'authoritative-grpc-fallback', reason);
      return exec.fallback();
    } catch {
      if (exec.fallback) {
        config.observability?.recordReadRoute(
          exec.queryKind,
          'authoritative-grpc-fallback',
          'read_db_error',
        );
        return exec.fallback();
      }
      throw new Error(`Read model failed for ${exec.queryKind} with no fallback configured`);
    }
  },
};

function routeCqrsQuery<T>(config: CqrsRouteConfig, exec: CqrsReadExecution<T>): Promise<T> {
  const strategy = READ_ROUTING_STRATEGIES[config.mode];
  return strategy(config, exec);
}

/**
 * Strategy-driven CQRS Query Router for Payment Status (`GET /api/v1/payments/:paymentId`).
 */
export class CqrsPaymentStatusRouter implements PaymentStatusReadPort {
  constructor(
    private readonly readDao: PaymentStatusReadPort,
    private readonly fallbackDao: PaymentStatusReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return routeCqrsQuery(this.routeConfig, {
      queryKind: 'status',
      payerId,
      read: () => this.readDao.find(payerId, paymentId),
      fallback: () => this.fallbackDao.find(payerId, paymentId),
      isMissing: (result) => result === null,
    });
  }
}

/**
 * Strategy-driven CQRS Query Router for Consolidated Payment Timeline.
 */
export class CqrsPaymentTimelineRouter implements PaymentTimelineReadPort {
  constructor(
    private readonly readDao: PaymentTimelineReadPort,
    private readonly fallbackDao: PaymentTimelineReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    return routeCqrsQuery(this.routeConfig, {
      queryKind: 'timeline',
      payerId,
      read: () => this.readDao.findTimeline(payerId, paymentId),
      fallback: () => this.fallbackDao.findTimeline(payerId, paymentId),
      isMissing: (result) => result === null,
    });
  }
}

/**
 * Strategy-driven CQRS Query Router for Paginated Payment History.
 */
export class CqrsPaymentHistoryRouter implements PaymentHistoryReadPort {
  constructor(
    private readonly readDao: PaymentHistoryReadPort,
    private readonly routeConfig: CqrsRouteConfig,
    private readonly fallbackDao?: PaymentHistoryReadPort,
  ) {}

  list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]> {
    return routeCqrsQuery(this.routeConfig, {
      queryKind: 'history',
      payerId,
      read: () => this.readDao.list(payerId, cursor, limit, filters),
      fallback: this.fallbackDao
        ? () => this.fallbackDao!.list(payerId, cursor, limit, filters)
        : undefined,
      isMissing: () => false,
    });
  }
}
