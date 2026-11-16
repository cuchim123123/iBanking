import type { PaymentTimelineResponse } from '@ibanking/contracts';
import type {
  HistoryCursor,
  HistoryEntry,
  HistoryFilters,
  PaymentHistoryReadPort,
} from '../ports/dao/payment-history.dao.port';
import type {
  PaymentStatusReadPort,
  PaymentStatusView,
} from '../ports/dao/payment-status.dao.port';
import type { PaymentTimelineReadPort } from '../ports/dao/payment-timeline.dao.port';
import type {
  ReadModelObservabilityPort,
  ReadModelQueryKind,
  ReadProjectionWatermarkPort,
  WritePayerWatermarkPort,
} from '../ports/dao/read-model-watermark.port';

export type ReadModelMode = 'write' | 'shadow' | 'read_with_watermark_fallback';

export interface CqrsRouteConfig {
  readonly mode: ReadModelMode;
  readonly writeWatermarks: WritePayerWatermarkPort;
  readonly readWatermarks: ReadProjectionWatermarkPort;
  readonly observability: ReadModelObservabilityPort;
}

function canonicalizeHistory(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.map((entry) => ({
    paymentId: entry.paymentId,
    invoiceId: entry.invoiceId,
    amountVnd: entry.amountVnd,
    postedAt: entry.postedAt,
  }));
}

function canonicalizeStatus(view: PaymentStatusView | null): unknown {
  if (!view) return null;
  return {
    paymentId: view.paymentId,
    invoiceId: view.invoiceId,
    amountVnd: view.amountVnd,
    status: view.status,
    failureCode: view.failureCode ?? null,
    deliveryStatus: view.deliveryStatus,
    otpExpiresAt: view.otpExpiresAt.toISOString(),
    createdAt: view.createdAt.toISOString(),
    completedAt: view.completedAt ? view.completedAt.toISOString() : null,
  };
}

function canonicalizeTimeline(timeline: PaymentTimelineResponse | null): unknown {
  if (!timeline) return null;
  return {
    paymentId: timeline.paymentId,
    invoiceId: timeline.invoiceId,
    ...(timeline.studentId !== undefined ? { studentId: timeline.studentId } : {}),
    amountVnd: timeline.amountVnd,
    status: timeline.status,
    deliveryStatus: timeline.deliveryStatus,
    receiptStatus: timeline.receiptStatus,
    steps: timeline.steps.map((step) => ({
      stepType: step.stepType,
      title: step.title,
      detail: step.detail,
      occurredAt: step.occurredAt,
    })),
  };
}

async function routeCqrsRead<T>(params: {
  query: ReadModelQueryKind;
  payerId: string;
  config: CqrsRouteConfig;
  writeQuery: () => Promise<T>;
  readQuery: () => Promise<T>;
  canonicalize: (value: T) => unknown;
}): Promise<T> {
  const { query, payerId, config, writeQuery, readQuery, canonicalize } = params;

  if (config.mode === 'write') {
    config.observability.recordReadRoute(query, 'write-configured');
    return writeQuery();
  }

  if (config.mode === 'shadow') {
    const writeResult = await writeQuery();
    config.observability.recordReadRoute(query, 'write-configured');

    if (config.readWatermarks.isAvailable()) {
      try {
        const [writeSeq, readWatermark] = await Promise.all([
          config.writeWatermarks.findLastSeq(payerId),
          config.readWatermarks.findWatermark(payerId),
        ]);
        const projectedSeq = readWatermark?.maxContiguousSeq ?? 0n;
        if (projectedSeq >= writeSeq) {
          const readResult = await readQuery();
          const left = JSON.stringify(canonicalize(writeResult));
          const right = JSON.stringify(canonicalize(readResult));
          if (left !== right) {
            config.observability.recordShadowDrift(
              query,
              payerId,
              `Parity mismatch at watermark ${projectedSeq.toString()} (write=${writeSeq.toString()})`,
            );
          }
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        config.observability.recordShadowDrift(query, payerId, `Shadow check error: ${reason}`);
      }
    }

    return writeResult;
  }

  if (!config.readWatermarks.isAvailable()) {
    config.observability.recordReadRoute(query, 'write-fallback', 'read_db_unconfigured');
    return writeQuery();
  }

  try {
    const [writeSeq, readWatermark] = await Promise.all([
      config.writeWatermarks.findLastSeq(payerId),
      config.readWatermarks.findWatermark(payerId),
    ]);
    const projectedSeq = readWatermark?.maxContiguousSeq ?? 0n;
    if (projectedSeq < writeSeq) {
      config.observability.recordReadRoute(
        query,
        'write-fallback',
        `watermark_lag:${projectedSeq.toString()}<${writeSeq.toString()}`,
      );
      return writeQuery();
    }

    const readResult = await readQuery();
    config.observability.recordReadRoute(query, 'read-db');
    return readResult;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'read_db_error';
    config.observability.recordReadRoute(query, 'write-fallback', `read_db_error:${reason}`);
    return writeQuery();
  }
}

export class CqrsPaymentHistoryRouter implements PaymentHistoryReadPort {
  constructor(
    private readonly writeDao: PaymentHistoryReadPort,
    private readonly readDao: PaymentHistoryReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  list(
    payerId: string,
    cursor: HistoryCursor | null,
    limit: number,
    filters?: HistoryFilters,
  ): Promise<HistoryEntry[]> {
    return routeCqrsRead({
      query: 'history',
      payerId,
      config: this.routeConfig,
      writeQuery: () => this.writeDao.list(payerId, cursor, limit, filters),
      readQuery: () => this.readDao.list(payerId, cursor, limit, filters),
      canonicalize: canonicalizeHistory,
    });
  }
}

export class CqrsPaymentStatusRouter implements PaymentStatusReadPort {
  constructor(
    private readonly writeDao: PaymentStatusReadPort,
    private readonly readDao: PaymentStatusReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  find(payerId: string, paymentId: string): Promise<PaymentStatusView | null> {
    return routeCqrsRead({
      query: 'status',
      payerId,
      config: this.routeConfig,
      writeQuery: () => this.writeDao.find(payerId, paymentId),
      readQuery: () => this.readDao.find(payerId, paymentId),
      canonicalize: canonicalizeStatus,
    });
  }
}

export class CqrsPaymentTimelineRouter implements PaymentTimelineReadPort {
  constructor(
    private readonly writeDao: PaymentTimelineReadPort,
    private readonly readDao: PaymentTimelineReadPort,
    private readonly routeConfig: CqrsRouteConfig,
  ) {}

  findTimeline(payerId: string, paymentId: string): Promise<PaymentTimelineResponse | null> {
    return routeCqrsRead({
      query: 'timeline',
      payerId,
      config: this.routeConfig,
      writeQuery: () => this.writeDao.findTimeline(payerId, paymentId),
      readQuery: () => this.readDao.findTimeline(payerId, paymentId),
      canonicalize: canonicalizeTimeline,
    });
  }
}
